import { readFile, rm } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { carriedLapFrames } from "@raceiq/analysis-core/racing/laps/lap-clock";
import { gunzipBufferSync, isGzip } from "@raceiq/capture-formats/session/framing";
import { fullFrameOffsets, planSliceCuts } from "@raceiq/capture-formats/session/slice-plan";
import { encodeGzipMember, locateGzipMembers, type GzipMember } from "@raceiq/capture-formats/session/sliced-gzip";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { coveredIntervals, describeLapPackets, lapPositions, type LapRangeAxis, type LapRangeFacts } from "../db/lap-range";
import { decodeLapSliceBytes, finishLapSlice } from "../db/lap-slices";
import { decodeLapFrameWindow, finishLapPackets } from "../db/telemetry-replay-storage";
import { writeVerifiedGzipMembers } from "./gzip-swap";
import { encodeLapSliceIndex, type LapSlice, type LapSliceIndex } from "./lap-slice-index";
import { lapSlicingJob, type LapSlicingInput, type LapSlicingResult } from "./lap-slice-job";

/** Each slice stores parser state; in a shorter one that state outweighs the frames. */
const MIN_SLICE_FRAMES = 128;

interface LapFrame {
  readonly offset: number;
  /** Packets decoded before this frame, counting the running start. */
  readonly packetsBefore: number;
}

interface WholeLap {
  readonly packets: TelemetryPacket[];
  readonly frames: readonly LapFrame[];
  readonly decodedPackets: number;
  readonly trimmedPackets: number;
  readonly facts: LapRangeFacts;
  readonly positions: Readonly<Record<LapRangeAxis, (number | null)[]>>;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function needsTimestampRepair(packets: readonly TelemetryPacket[]): boolean {
  const carried = carriedLapFrames(packets);
  return carried !== null && packets.slice(0, carried.count).some((packet) => packet.extendedRaceIQ?.frameTimeMs === undefined);
}

async function decodeWholeLap({ path, gameId, frameByteOffset, frameCount }: LapSlicingInput): Promise<WholeLap> {
  const frames: LapFrame[] = [];
  let decodedPackets = 0;
  const { packets, trailing } = await decodeLapFrameWindow(
    { rawFile: path, source: null, gameId, carId: "", trackId: "" }, frameByteOffset, frameCount,
    (offset, packet) => {
      frames.push({ offset, packetsBefore: decodedPackets });
      if (packet) decodedPackets++;
    },
  );
  if (needsTimestampRepair(packets)) throw new Error("Lap timestamps need whole-lap repair");
  const { trimmedPackets } = finishLapPackets(packets, trailing, getServerGame(gameId));
  const facts = describeLapPackets(gameId, packets);
  return {
    packets, frames, decodedPackets, trimmedPackets, facts,
    positions: {
      fraction: lapPositions(gameId, facts, "fraction", packets),
      distance: lapPositions(gameId, facts, "distance", packets),
      time: lapPositions(gameId, facts, "time", packets),
    },
  };
}

function planSliceOffsets({ frames, decodedPackets, trimmedPackets, facts, positions }: WholeLap, decoded: Buffer): number[] {
  const track = facts.axes.distance ? positions.distance : positions.fraction;
  const framePositions = frames.map(({ packetsBefore }, frame) => {
    const packetsAfter = frames[frame + 1]?.packetsBefore ?? decodedPackets;
    return packetsAfter > packetsBefore ? track[packetsBefore - trimmedPackets] ?? null : null;
  });
  const fullFrames = fullFrameOffsets(decoded);
  // The delayed finish is appended after the lap's last packet, so the last slice must hold one.
  const cuts = planSliceCuts(framePositions, (frame) => fullFrames.has(frames[frame]!.offset) && frames[frame]!.packetsBefore < decodedPackets, MIN_SLICE_FRAMES);
  return [0, ...cuts.map((frame) => frames[frame]!.offset)];
}

function describeSlices({ frames, decodedPackets, trimmedPackets, packets, positions }: WholeLap, members: readonly GzipMember[]): LapSlice[] {
  const frameByOffset = new Map(frames.map(({ offset }, frame) => [offset, frame]));
  const starts = members.map(({ decodedOffset }, slice) => slice === 0 ? 0 : frameByOffset.get(decodedOffset));
  return members.map((member, slice) => {
    const start = starts[slice];
    const end = slice + 1 < members.length ? starts[slice + 1] : frames.length;
    if (start === undefined || end === undefined || end < start) throw new Error("A slice does not start at a lap frame");
    const decodedBefore = frames[start]?.packetsBefore ?? decodedPackets;
    const decodedAfter = frames[end]?.packetsBefore ?? decodedPackets;
    const firstPacketIndex = Math.max(0, decodedBefore - trimmedPackets);
    const nextPacketIndex = slice + 1 < members.length ? Math.max(0, decodedAfter - trimmedPackets) : packets.length;
    const packetCount = nextPacketIndex - firstPacketIndex;
    return {
      ...member,
      frameCount: end - start,
      skippedPackets: Math.min(decodedAfter, Math.max(decodedBefore, trimmedPackets)) - decodedBefore,
      firstPacketIndex,
      packetCount,
      intervals: {
        fraction: coveredIntervals("fraction", positions.fraction, firstPacketIndex, packetCount),
        distance: coveredIntervals("distance", positions.distance, firstPacketIndex, packetCount),
        time: coveredIntervals("time", positions.time, firstPacketIndex, packetCount),
      },
      parserState: null,
    };
  });
}

function captureParserState(gameId: LapSlicingInput["gameId"], parserState: unknown): Uint8Array | null {
  const game = getServerGame(gameId);
  if (game.captureParserCheckpoint) {
    const checkpoint = game.captureParserCheckpoint(parserState);
    if (!checkpoint) throw new Error("Parser state cannot be saved between slices");
    return checkpoint;
  }
  if (parserState !== null && !game.parserStateIsFrameLocal) throw new Error("Parser state cannot be saved between slices");
  return null;
}

/** Decodes each slice from its own saved state and requires the packets of the whole-lap load. */
function buildVerifiedIndex(input: LapSlicingInput, lap: WholeLap, stored: readonly Buffer[], members: readonly GzipMember[]): LapSliceIndex {
  const slices = describeSlices(lap, members);
  const index: LapSliceIndex = { gameId: input.gameId, frameByteOffset: input.frameByteOffset, facts: lap.facts, slices };
  for (let slice = 0; slice < slices.length; slice++) {
    const { decoded, parserState } = decodeLapSliceBytes(index, slice, stored[slice]!);
    const packets = finishLapSlice(index, decoded);
    const { firstPacketIndex, packetCount } = slices[slice]!;
    if (packets.length !== packetCount) throw new Error(`Slice ${slice} has ${packets.length} packets instead of ${packetCount}`);
    const wrong = packets.findIndex((packet, offset) => !isDeepStrictEqual(packet, lap.packets[firstPacketIndex + offset]));
    if (wrong !== -1) throw new Error(`Slice ${slice} differs from the whole lap at packet ${firstPacketIndex + wrong}`);
    const next = slices[slice + 1];
    if (next) slices[slice + 1] = { ...next, parserState: captureParserState(input.gameId, parserState) };
  }
  return index;
}

function encodeSlices(decoded: Buffer, offsets: readonly number[]): { stored: Buffer[]; members: GzipMember[] } {
  const stored: Buffer[] = [];
  const members: GzipMember[] = [];
  let offset = 0;
  for (const [slice, decodedOffset] of offsets.entries()) {
    const bytes = decoded.subarray(decodedOffset, offsets[slice + 1] ?? decoded.length);
    const member = encodeGzipMember(bytes, slice === 0 ? decoded.length : undefined);
    stored.push(member);
    members.push({ offset, length: member.length, decodedOffset, decodedLength: bytes.length });
    offset += member.length;
  }
  return { stored, members };
}

/**
 * Rewrites a lap file in slices unless it already is, and indexes them. A lap that cannot be indexed still gets a
 * valid sliced file; only a problem with the file itself rejects.
 */
export async function sliceLapRecording(input: LapSlicingInput): Promise<LapSlicingResult> {
  // The pool can run a job again after its worker died.
  await rm(input.tempPath, { force: true });
  const source = await readFile(input.path);
  const decoded = isGzip(source) ? gunzipBufferSync(source) : source;
  if (decoded.length !== input.byteLength) throw new Error("Capture file changed before it was sliced");

  let lap: WholeLap | null = null;
  let failure: string | null = null;
  try {
    lap = await decodeWholeLap(input);
  } catch (error) {
    failure = errorText(error);
  }

  const located = locateGzipMembers(source);
  let stored: Buffer[];
  let members: GzipMember[];
  if (located) {
    members = located;
    stored = located.map(({ offset, length }) => source.subarray(offset, offset + length));
  } else {
    ({ stored, members } = encodeSlices(decoded, lap ? planSliceOffsets(lap, decoded) : [0]));
    const storedBytes = stored.reduce((sum, member) => sum + member.length, 0);
    if (storedBytes >= decoded.length) return { replacesFile: false, index: null, failure: "Compression does not shrink the recording" };
    await writeVerifiedGzipMembers(input.tempPath, stored, decoded);
  }

  let index: Uint8Array | null = null;
  if (lap) {
    try {
      index = encodeLapSliceIndex(buildVerifiedIndex(input, lap, stored, members));
    } catch (error) {
      failure = errorText(error);
    }
  }
  return { replacesFile: located === null, index, failure };
}

export const lapSlicingWorkerJob: WorkerJob<LapSlicingInput, LapSlicingResult> = {
  token: lapSlicingJob,
  prepareLap: true,
  run: sliceLapRecording,
};
