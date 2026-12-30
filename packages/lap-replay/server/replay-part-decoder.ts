import { getLapSliceSource, readLapSlicePackets, readLapSliceStart } from "@raceiq/backend-core/db/lap-range-queries";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { readLapSliceBytes, type LapSliceSource } from "@raceiq/backend-core/db/lap-slices";
import type { LapReplaySource } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { createRawCaptureIdentity, type RawCaptureIdentity } from "@raceiq/backend-core/session-capture/identity";
import { visitTelemetryReplayFrames } from "@raceiq/backend-core/telemetry/replay";
import { encodeParserBootstrapFrame, iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { decodeStoredPiece } from "@raceiq/capture-formats/session/stored-file";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { encodeReplayPart, type ReplayPartSamples, type SemanticReplayFrame } from "@raceiq/lap-replay-contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { collectReplaySamples, flagReplayMotion, measureReplayClock, replayGapSeconds, semanticFrameSource, spreadHeldDistance, type ReplaySamples } from "../shared/prepare-samples";
import {
  replayPartsToken, replayPartToken,
  type ReplayFailure, type ReplayPartCut, type ReplayPartInput, type ReplayPartResult, type ReplayPartsInput, type ReplayPartsLayout, type ReplayPartsResult,
} from "./lap-job-tokens";
import { heldChannels, layOutSlicedLap, LONGEST_LEAD_IN_MS, readSampleFrames } from "./replay-parts-layout";
import { createReplayFrameReader, loadReplayRawCapture, nativeSectorStarts } from "./semantic-replay-decoder";

const failed = (error: unknown): ReplayFailure => ({ status: 422, json: { error: error instanceof Error ? error.message : "Unable to replay telemetry" } });
const replayPackets = (gameId: GameId, packets: TelemetryPacket[]) => getServerGame(gameId).lapPolicy?.replayPackets?.(packets) ?? packets;

async function readWholeLap({ lapId, meta }: ReplayPartsInput): Promise<TelemetryPacket[] | ReplayFailure> {
  const lap = await getLapById(lapId, meta.processing);
  if (!lap) return { status: 404, json: { code: "LAP_NOT_FOUND", error: "Lap not found" } };
  if (lap.parseError) return { status: 422, json: { error: lap.parseError, parseError: lap.parseError } };
  const packets = replayPackets(lap.gameId, lap.telemetry);
  if (packets.length === 0) throw new Error(`Lap ${lapId} has no replayable telemetry`);
  return packets;
}

function layOutWholeLap(input: ReplayPartsInput, packets: TelemetryPacket[]): ReplayPartsLayout {
  const { gameId } = input.source;
  const frames = readSampleFrames(input.lapId, input.source, packets);
  const maximumGapSeconds = replayGapSeconds(gameId, () => packets.map((_, frame) => frames.observedAt(frame)));
  const { time } = collectReplaySamples(frames, { clock: measureReplayClock(frames), maximumGapSeconds });
  return {
    frameCount: packets.length, requestedSemanticIds: input.semanticIds,
    sectorTimes: input.meta.sectorTimes ?? null, sectorStarts: nativeSectorStarts(gameId, packets[0]) ?? null,
    maximumGapSeconds: maximumGapSeconds ?? null,
    parts: [{ firstFrame: 0, frameCount: packets.length, startSeconds: time[0] ?? 0, endSeconds: time.at(-1) ?? 0 }],
    sliced: null,
  };
}

async function layOutLap(input: ReplayPartsInput): Promise<ReplayPartsResult> {
  if (!input.wholeLap) {
    try {
      const source = await getLapSliceSource(input.lapId);
      const layout = source && await layOutSlicedLap(input, source);
      if (layout) return { ok: true, layout };
    } catch (error) {
      console.debug(`[ReplayParts] Reading lap ${input.lapId} whole:`, error);
    }
  }
  const packets = await readWholeLap(input);
  return Array.isArray(packets) ? { ok: true, layout: layOutWholeLap(input, packets) } : { ok: false, ...packets };
}

function encodeSamples(samples: ReplaySamples, motion: Uint8Array, firstFrame: number, first: number, end: number): ReplayPartSamples {
  const { run } = samples;
  const runs = new Uint32Array(end - first);
  for (let sample = first + 1; sample < end; sample++) runs[sample - first] = runs[sample - first - 1]! + (run[sample] === run[sample - 1] ? 0 : 1);
  return {
    frame: Uint32Array.from(samples.frame.slice(first, end), (frame) => frame - firstFrame),
    time: Float64Array.from(samples.time.slice(first, end)),
    distance: Float64Array.from(samples.distance.slice(first, end)),
    run: runs,
    motion: motion.slice(first, end),
    continuesRun: first > 0 && first < end && run[first] === run[first - 1],
  };
}

async function encodeWholeLap(input: ReplayPartInput): Promise<ReplayPartResult> {
  const { lapId, meta, source, capture, semanticIds, layout } = input;
  const packets = await readWholeLap(input);
  if (!Array.isArray(packets)) return { ok: false, ...packets };
  const rawCapture = await loadReplayRawCapture(source, meta, capture);
  const frames: SemanticReplayFrame[] = [];
  const readFrame = createReplayFrameReader(source.gameId, true);
  visitTelemetryReplayFrames(lapId, source, packets, semanticIds, (frame, _resolver, slots) => { frames.push(readFrame(frame, slots)); }, rawCapture);
  const values = semanticFrameSource(frames);
  const samples = collectReplaySamples(values, { clock: measureReplayClock(values), maximumGapSeconds: layout.maximumGapSeconds ?? undefined });
  spreadHeldDistance(values, samples);
  return { ok: true, body: encodeReplayPart(0, frames, encodeSamples(samples, flagReplayMotion(values, samples), 0, 0, samples.time.length)) };
}

class InseparableLap extends Error {}

const hasRecorderTime = (packet: TelemetryPacket) => packet.extendedRaceIQ?.frameTimeMs !== undefined;
const observedMilliseconds = (packet: TelemetryPacket) => packet.extendedRaceIQ?.frameTimeMs ?? packet.TimestampMS;
const sessionTick = (packet: TelemetryPacket) => packet.iracing?.sessionTick ?? -1;

const recorderClockBreaks = (previous: TelemetryPacket, packet: TelemetryPacket) =>
  observedMilliseconds(packet) < observedMilliseconds(previous) || hasRecorderTime(packet) !== hasRecorderTime(previous);
const sessionClockBreaks = (previous: TelemetryPacket, packet: TelemetryPacket) =>
  packet.sessionUID !== previous.sessionUID || sessionTick(packet) < sessionTick(previous);

/** Every neighbouring pair of packets is in at least one part, so a lap that passes in every part passes as a whole. */
function assertSeparable(gameId: GameId, packets: TelemetryPacket[], checksObservedTime: boolean): void {
  const kept = replayPackets(gameId, packets);
  if (kept.length !== packets.length || kept.some((packet, index) => packet !== packets[index])) throw new InseparableLap("The replay leaves out packets of this lap");
  for (let index = 1; index < packets.length; index++) {
    const previous = packets[index - 1]!, packet = packets[index]!;
    if (checksObservedTime && recorderClockBreaks(previous, packet)) throw new InseparableLap("The recorder clock went back");
    // Native iRacing values belong to a packet only while no other packet has the same tick.
    if (gameId === "iracing" && sessionClockBreaks(previous, packet)) throw new InseparableLap("The session clock went back");
  }
}

/** The recording of some slices as if it were a file of its own, for values that only the iRacing source frames have. */
async function readNativeSlices(source: LapSliceSource, replay: LapReplaySource, firstSlice: number, lastSlice: number): Promise<{ replay: LapReplaySource; capture: RawCaptureIdentity }> {
  const { gameId, slices, frameByteOffset } = source.index;
  const numbers = Array.from({ length: lastSlice - firstSlice + 1 }, (_, offset) => firstSlice + offset);
  const stored = await readLapSliceBytes(source, numbers);
  const { parserState } = slices[firstSlice]!;
  const bytes = Buffer.concat([
    ...(parserState ? [encodeParserBootstrapFrame(gameId, parserState)] : []),
    ...stored.map((piece, position) => decodeStoredPiece(piece, slices[numbers[position]!]!.decodedLength)),
  ]);
  let rawByteOffset = firstSlice === 0 ? frameByteOffset : -1;
  for (const record of iterateSessionCaptureRecords(bytes, undefined, { strict: true })) {
    if (rawByteOffset < 0 && record.kind === "frame") rawByteOffset = record.offset;
    if (record.kind === "segment-context" && rawByteOffset >= 0 && record.offset > rawByteOffset) throw new InseparableLap("The lap holds repeated context frames");
  }
  const rawFrameCount = numbers.reduce((sum, slice) => sum + slices[slice]!.frameCount, 0);
  return { replay: { ...replay, rawByteOffset, rawFrameCount }, capture: createRawCaptureIdentity(bytes, "identity") };
}

interface PartPackets {
  readonly packets: TelemetryPacket[];
  /** Whole-lap number of `packets[0]`. */
  readonly firstFrame: number;
  /** Packets before this one are only read for how long channels hold their value. */
  readonly leadIn: number;
}

async function readPacketsBetween(source: LapSliceSource, start: ReplayPartCut | undefined, end: ReplayPartCut | undefined): Promise<TelemetryPacket[]> {
  const { slices } = source.index;
  const slice = start?.slice ?? 0;
  if (!end) return readLapSlicePackets(source, slice, slices.length - 1);
  const before = await readLapSlicePackets(source, slice, end.slice - 1);
  const moment = await readLapSliceStart(source, end.slice, end.momentEnd - slices[end.slice]!.firstPacketIndex);
  return [...before, ...moment].slice(0, end.momentEnd - slices[slice]!.firstPacketIndex);
}

/** The packets in front of a slice from the last one observed before `from`. */
async function readLeadIn(source: LapSliceSource, slice: number, from: number): Promise<TelemetryPacket[]> {
  let first = slice;
  let packets: TelemetryPacket[] = [];
  while (first > 0 && !(packets.length > 0 && observedMilliseconds(packets[0]!) < from)) {
    first--;
    packets = [...await readLapSlicePackets(source, first, first), ...packets];
  }
  return packets.slice(Math.max(0, packets.findLastIndex((packet) => observedMilliseconds(packet) < from)));
}

async function readPartPackets(source: LapSliceSource, layout: ReplayPartsLayout, part: number, held: readonly { staleAfterMs: number }[]): Promise<PartPackets> {
  const { clock, cuts } = layout.sliced!;
  const start = cuts[part - 1];
  const packets = await readPacketsBetween(source, start, cuts[part]);
  if (!start) return { packets, firstFrame: 0, leadIn: 0 };

  const { firstPacketIndex } = source.index.slices[start.slice]!;
  const elapsed = observedMilliseconds(packets.at(-1)!) - clock.firstObservedAt!;
  const needed = Math.max(0, ...held.map(({ staleAfterMs }) => staleAfterMs).filter((staleAfterMs) => elapsed > staleAfterMs));
  if (needed === 0) return { packets, firstFrame: firstPacketIndex, leadIn: 0 };
  if (needed > LONGEST_LEAD_IN_MS) throw new InseparableLap("Channels hold their value longer than a part can look back");
  const before = await readLeadIn(source, start.slice, observedMilliseconds(packets[0]!) - needed);
  return { packets: [...before, ...packets], firstFrame: firstPacketIndex - before.length, leadIn: before.length };
}

/** The samples of a part whose frames start at `from`. Throws unless they start and end where its neighbours do. */
function partSampleRange({ frame, time, stopped }: ReplaySamples, { parts }: ReplayPartsLayout, part: number, from: number): { first: number; end: number } {
  const { frameCount, startSeconds, endSeconds } = parts[part]!;
  const to = from + frameCount;
  const first = frame.findIndex((index) => index >= from);
  const next = frame.findIndex((index) => index >= to);
  const end = next === -1 ? frame.length : next;
  const startsAtMoment = part === 0 ? first === 0 : first > 0 && frame[first - 1] === from - 1;
  const endsAtMoment = part === parts.length - 1 ? next === -1 && time.at(-1) === endSeconds : time[end] === endSeconds && frame[end - 1] === to - 1;
  if (stopped || !startsAtMoment || !endsAtMoment || time[first] !== startSeconds) throw new InseparableLap("The part does not join its neighbours");
  return { first, end };
}

async function encodeSlicedPart({ lapId, source: replaySource, semanticIds, layout, part }: ReplayPartInput): Promise<ReplayPartResult> {
  const sliced = layout.sliced!;
  const { gameId } = replaySource;
  const source = await getLapSliceSource(lapId);
  if (!source) throw new InseparableLap("The lap no longer has usable slices");
  if (source.fileIdentity !== sliced.fileIdentity) return { ok: false, layoutProblem: "replaced" };

  const held = heldChannels(gameId, semanticIds);
  const { packets, firstFrame, leadIn } = await readPartPackets(source, layout, part, held);
  assertSeparable(gameId, packets, held.length > 0);
  const native = gameId === "iracing"
    ? await readNativeSlices(source, replaySource, sliced.cuts[part - 1]?.slice ?? 0, sliced.cuts[part]?.slice ?? source.index.slices.length - 1)
    : undefined;

  const frames: SemanticReplayFrame[] = [];
  const readFrame = createReplayFrameReader(gameId, true);
  visitTelemetryReplayFrames(lapId, native?.replay ?? replaySource, packets, semanticIds, (frame, resolver, slots) => {
    if (frame.sequence >= leadIn) frames.push(readFrame(frame, slots, firstFrame + frame.sequence));
    else for (const { semanticId } of held) frame.view.resolveSample(resolver.slot(semanticId));
  }, native?.capture);

  const values = semanticFrameSource(frames);
  const firstRead = firstFrame + leadIn;
  const { firstFrame: partFrame, frameCount } = layout.parts[part]!;
  const samples = collectReplaySamples(values, { clock: sliced.clock, distanceOrigin: sliced.distanceOrigin, maximumGapSeconds: layout.maximumGapSeconds ?? undefined, firstFrame: firstRead });
  const from = partFrame - firstRead;
  const { first, end } = partSampleRange(samples, layout, part, from);
  spreadHeldDistance(values, samples);
  return { ok: true, body: encodeReplayPart(partFrame, frames.slice(from, from + frameCount), encodeSamples(samples, flagReplayMotion(values, samples), from, first, end)) };
}

export const replayPartsJob: WorkerJob<ReplayPartsInput, ReplayPartsResult> = {
  token: replayPartsToken,
  prepareLap: true,
  async run(input) {
    try {
      return await layOutLap(input);
    } catch (error) {
      return { ok: false, ...failed(error) };
    }
  },
};

export const replayPartJob: WorkerJob<ReplayPartInput, ReplayPartResult> = {
  token: replayPartToken,
  prepareLap: true,
  async run(input) {
    if (!input.layout.sliced) {
      try {
        return await encodeWholeLap(input);
      } catch (error) {
        return { ok: false, ...failed(error) };
      }
    }
    try {
      return await encodeSlicedPart(input);
    } catch (error) {
      console.debug(`[ReplayParts] Lap ${input.lapId} cannot be read in parts:`, error);
      return { ok: false, layoutProblem: "inseparable" };
    }
  },
  transfer: (result) => (result.ok ? [result.body.buffer] : []),
};
