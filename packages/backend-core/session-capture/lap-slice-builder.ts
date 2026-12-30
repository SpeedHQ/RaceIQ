import { readFile, rm } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { carriedLapFrames } from "@raceiq/analysis-core/racing/laps/lap-clock";
import { fullFrameOffsets, planSliceCuts } from "@raceiq/capture-formats/session/slice-plan";
import { locateGzipMembers } from "@raceiq/capture-formats/session/sliced-gzip";
import { decodeStoredBytes } from "@raceiq/capture-formats/session/stored-file";
import { isZstdPieces, locateZstdPieces, type StoredPiece } from "@raceiq/capture-formats/session/zstd-pieces";
import { STREAMED_PIECE_BYTES, writeVerifiedZstd } from "@raceiq/capture-formats/session/zstd-writer";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { coveredIntervals, describeLapPackets, lapPositions, type LapRangeAxis, type LapRangeFacts } from "../db/lap-range";
import { decodeLapSliceBytes, finishLapSlice } from "../db/lap-slices";
import { decodeLapFrameWindow, finishLapPackets } from "../db/telemetry-replay-storage";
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
  const { firstDistance, lastDistance } = facts;
  const lapMetres = facts.axes.distance && firstDistance !== null && lastDistance !== null ? lastDistance - firstDistance : null;
  // The delayed finish is appended after the lap's last packet, so the last slice must hold one.
  const canStartSlice = (frame: number) => fullFrames.has(frames[frame]!.offset) && frames[frame]!.packetsBefore < decodedPackets;
  const cuts = planSliceCuts(framePositions, canStartSlice, MIN_SLICE_FRAMES, lapMetres);
  return [0, ...cuts.map((frame) => frames[frame]!.offset)];
}

function describeSlices({ frames, decodedPackets, trimmedPackets, packets, positions }: WholeLap, pieces: readonly StoredPiece[]): LapSlice[] {
  const frameByOffset = new Map(frames.map(({ offset }, frame) => [offset, frame]));
  const starts = pieces.map(({ decodedOffset }, slice) => slice === 0 ? 0 : frameByOffset.get(decodedOffset));
  return pieces.map((piece, slice) => {
    const start = starts[slice];
    const end = slice + 1 < pieces.length ? starts[slice + 1] : frames.length;
    if (start === undefined || end === undefined || end < start) throw new Error("A slice does not start at a lap frame");
    const decodedBefore = frames[start]?.packetsBefore ?? decodedPackets;
    const decodedAfter = frames[end]?.packetsBefore ?? decodedPackets;
    const firstPacketIndex = Math.max(0, decodedBefore - trimmedPackets);
    const nextPacketIndex = slice + 1 < pieces.length ? Math.max(0, decodedAfter - trimmedPackets) : packets.length;
    const packetCount = nextPacketIndex - firstPacketIndex;
    return {
      ...piece,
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
function buildVerifiedIndex(input: LapSlicingInput, lap: WholeLap, stored: Buffer, pieces: readonly StoredPiece[]): LapSliceIndex {
  const slices = describeSlices(lap, pieces);
  const index: LapSliceIndex = { gameId: input.gameId, frameByteOffset: input.frameByteOffset, facts: lap.facts, slices };
  for (let slice = 0; slice < slices.length; slice++) {
    const { offset, length, firstPacketIndex, packetCount } = slices[slice]!;
    const { decoded, parserState } = decodeLapSliceBytes(index, slice, stored.subarray(offset, offset + length));
    const packets = finishLapSlice(index, decoded);
    if (packets.length !== packetCount) throw new Error(`Slice ${slice} has ${packets.length} packets instead of ${packetCount}`);
    const wrong = packets.findIndex((packet, position) => !isDeepStrictEqual(packet, lap.packets[firstPacketIndex + position]));
    if (wrong !== -1) throw new Error(`Slice ${slice} differs from the whole lap at packet ${firstPacketIndex + wrong}`);
    const next = slices[slice + 1];
    if (next) slices[slice + 1] = { ...next, parserState: captureParserState(input.gameId, parserState) };
  }
  return index;
}

/** Where the pieces of a lap file start. A lap that cannot be sliced is cut like any other file. */
function pieceOffsets(lap: WholeLap | null, decoded: Buffer): number[] {
  if (lap) return planSliceOffsets(lap, decoded);
  return Array.from({ length: Math.ceil(decoded.length / STREAMED_PIECE_BYTES) }, (_, piece) => piece * STREAMED_PIECE_BYTES);
}

/** The bytes the lap keeps on disk, and its pieces. Null pieces: the file stays as it is and cannot be read in part. */
interface StoredLap {
  readonly replacesFile: boolean;
  readonly stored: Buffer;
  readonly pieces: readonly StoredPiece[] | null;
}

/** Whether zstd pieces can serve as slices. A lap stored while its slicing job was broken has pieces of a fixed size. */
function piecesAreSlices(lap: WholeLap, pieces: readonly StoredPiece[], decoded: Buffer): boolean {
  if (pieces.length === 1) return planSliceOffsets(lap, decoded).length === 1;
  const frameOffsets = new Set(lap.frames.map(({ offset }) => offset));
  return pieces.every(({ decodedOffset }, piece) => piece === 0 || frameOffsets.has(decodedOffset));
}

async function storeLap(tempPath: string, source: Buffer, decoded: Buffer, lap: WholeLap | null): Promise<StoredLap> {
  const recuts = isZstdPieces(source);
  if (recuts) {
    const pieces = locateZstdPieces(source);
    if (!lap || piecesAreSlices(lap, pieces, decoded)) return { replacesFile: false, stored: source, pieces };
  }
  const offsets = pieceOffsets(lap, decoded);
  const storedBytes = await writeVerifiedZstd(tempPath, decoded.length, offsets.map((offset, piece) => decoded.subarray(offset, offsets[piece + 1])));
  // Slices take slightly more space than larger pieces, which reading them alone is worth.
  if (!recuts && storedBytes >= source.length) return { replacesFile: false, stored: source, pieces: locateGzipMembers(source) };
  const stored = await readFile(tempPath);
  return { replacesFile: true, stored, pieces: locateZstdPieces(stored) };
}

/**
 * Rewrites a lap file in zstd slices unless it already has them, and indexes them. A lap that cannot be indexed still
 * gets a valid file; only a problem with the file itself rejects.
 */
async function sliceLapRecording(input: LapSlicingInput): Promise<LapSlicingResult> {
  // The pool can run a job again after its worker died.
  await rm(input.tempPath, { force: true });
  const source = await readFile(input.path);
  const decoded = decodeStoredBytes(source);
  if (decoded.length !== input.byteLength) throw new Error("Capture file changed before it was sliced");

  let lap: WholeLap | null = null;
  let failure: string | null = null;
  try {
    lap = await decodeWholeLap(input);
  } catch (error) {
    failure = errorText(error);
  }

  const { replacesFile, stored, pieces } = await storeLap(input.tempPath, source, decoded, lap);
  if (!pieces) return { replacesFile, index: null, failure: "Compression does not shrink the recording" };

  let index: Uint8Array | null = null;
  if (lap) {
    try {
      index = encodeLapSliceIndex(buildVerifiedIndex(input, lap, stored, pieces));
    } catch (error) {
      failure = errorText(error);
    }
  }
  return { replacesFile, index, failure };
}

export const lapSlicingWorkerJob: WorkerJob<LapSlicingInput, LapSlicingResult> = {
  token: lapSlicingJob,
  prepareLap: true,
  run: sliceLapRecording,
};
