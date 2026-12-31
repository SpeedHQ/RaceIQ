import { decodeStoredPiece } from "@raceiq/capture-formats/session/stored-file";
import { MAX_CARRIED_FRAMES } from "@raceiq/analysis-core/racing/laps/lap-clock";
import { META_FRAME_MAGIC, readFramePrefix } from "@raceiq/capture-formats/session/framing";
import { readLapSlicePackets, readLapSliceStart } from "@raceiq/backend-core/db/lap-range-queries";
import { readLapSliceBytes, type LapSliceSource } from "@raceiq/backend-core/db/lap-slices";
import type { LapReplaySource } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { visitTelemetryReplayFrames } from "@raceiq/backend-core/telemetry/replay";
import type { ReplayPartRange, SemanticReplayFrame } from "@raceiq/lap-replay-contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { getBuiltinTelemetryDerivation } from "@raceiq/telemetry-core/telemetry/derivations/builtins";
import { DEFAULT_STALE_MS } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import {
  collectReplaySamples, measureReplayClock, replayGapSeconds, REPLAY_SAMPLE_SEMANTIC_IDS, semanticFrameSource, startsDistanceStep, type ReplaySampleOptions,
} from "../shared/prepare-samples";
import type { ReplayPartCut, ReplayPartsInput, ReplayPartsLayout } from "./lap-job-tokens";
import { createReplayFrameReader, nativeSectorStarts } from "./semantic-replay-decoder";

const TARGET_PARTS = 8;
const SHORTEST_PART_SECONDS = 5;
/** Usually holds a new distance reading: LMU refreshes distance every 20 frames. */
const SLICE_START_PACKETS = 64;
/** AC EVO briefly reports older clock readings; any other step back is a reset. */
const AC_EVO_CLOCK_JITTER_SECONDS = 0.25;
/** Longest stretch before a part that is read only to learn since when its channels hold their value. */
export const LONGEST_LEAD_IN_MS = DEFAULT_STALE_MS["pit-snapshot"];

interface HeldChannel {
  readonly semanticId: string;
  readonly staleAfterMs: number;
}

/** Channels that turn stale some time after their value last changed, so frames before a part decide their state. */
export function heldChannels(gameId: GameId, semanticIds: readonly string[]): HeldChannel[] {
  // LMU reports when each source was updated.
  if (gameId === "lmu") return [];
  const variables = new Map<string, (typeof TELEMETRY_CATALOG.variables)[number]>(TELEMETRY_CATALOG.variables.map((variable) => [variable.id, variable]));
  const staleAfter = (semanticId: string): number => {
    const mapping = variables.get(semanticId)!.games[gameId];
    if (mapping.kind === "unavailable") return 0;
    const inputs = mapping.kind === "derived" ? getBuiltinTelemetryDerivation(semanticId)?.inputs ?? [] : [];
    const own = mapping.freshness === "pit-snapshot" || mapping.freshness === "session-update" ? DEFAULT_STALE_MS[mapping.freshness] : 0;
    return Math.max(own, ...inputs.map((input) => staleAfter(input.semanticId)));
  };
  return semanticIds.map((semanticId) => ({ semanticId, staleAfterMs: staleAfter(semanticId) })).filter(({ staleAfterMs }) => staleAfterMs > 0);
}

export function readSampleFrames(lapId: number, source: LapReplaySource, packets: readonly TelemetryPacket[]) {
  const frames: SemanticReplayFrame[] = [];
  const readFrame = createReplayFrameReader(source.gameId, false);
  visitTelemetryReplayFrames(lapId, source, packets, REPLAY_SAMPLE_SEMANTIC_IDS, (frame, _resolver, slots) => { frames.push(readFrame(frame, slots)); });
  return semanticFrameSource(frames);
}

/** Times in the frame headers of one slice, up to one frame more than `frameCount`. Null when a frame has no recorded time. */
function recordedFrameTimes(bytes: Buffer, start: number, frameCount: number): number[] | null {
  const times: number[] = [];
  let offset = start;
  while (offset + 8 <= bytes.length && times.length <= frameCount) {
    if (bytes.readUInt32LE(offset) === META_FRAME_MAGIC) {
      offset += 8 + bytes.readUInt32LE(offset + 4);
      continue;
    }
    const prefix = readFramePrefix(bytes, offset);
    if (prefix?.frameTimeMs === undefined) return null;
    times.push(prefix.frameTimeMs);
    offset += prefix.prefixBytes + prefix.length;
  }
  return times;
}

/**
 * Times of all packets of a lap from the frame headers alone. Null when a frame has no recorded time or did not
 * become exactly one packet.
 */
async function recordedPacketTimes(source: LapSliceSource): Promise<number[] | null> {
  const { slices, frameByteOffset } = source.index;
  const stored = await readLapSliceBytes(source, slices.map((_, slice) => slice));
  const times: number[] = [];
  for (const [position, { decodedLength, frameCount, packetCount, skippedPackets }] of slices.entries()) {
    const bytes = decodeStoredPiece(stored[position]!, decodedLength);
    const found = recordedFrameTimes(bytes, position === 0 ? frameByteOffset : 0, frameCount);
    if (!found) return null;
    const owned = frameCount - skippedPackets;
    // A delayed finish adds the frame after the lap.
    if (packetCount !== owned && !(position === slices.length - 1 && packetCount === owned + 1)) return null;
    if (found.length < skippedPackets + packetCount) return null;
    times.push(...found.slice(skippedPackets, skippedPackets + packetCount));
  }
  return times;
}

/** Latest clock reading up to the end of every slice, or null when the index alone cannot place frames in time. */
function latestReadings({ index }: LapSliceSource): number[] | null {
  const { largestClockRollback } = index.facts;
  if (largestClockRollback === null || largestClockRollback > (index.gameId === "ac-evo" ? AC_EVO_CLOCK_JITTER_SECONDS : 0)) return null;
  const latest: number[] = [];
  for (const [slice, { packetCount, intervals }] of index.slices.entries()) {
    if (packetCount === 0) return null;
    if (intervals.time?.length !== 1) return null;
    const [min, max] = intervals.time[0]!;
    if (slice > 0 && min < 0) return null;
    latest.push(Math.max(latest.at(-1) ?? -Infinity, max));
  }
  return latest;
}

async function findCut(input: ReplayPartsInput, source: LapSliceSource, slice: number, previousTime: number, options: ReplaySampleOptions): Promise<ReplayPartCut | null> {
  const { firstPacketIndex, packetCount, skippedPackets } = source.index.slices[slice]!;
  if (skippedPackets > 0) return null;
  for (const wanted of [SLICE_START_PACKETS, packetCount]) {
    const packets = await readLapSliceStart(source, slice, wanted);
    const samples = collectReplaySamples(readSampleFrames(input.lapId, input.source, packets), { ...options, firstFrame: firstPacketIndex });
    for (let sample = 1; sample < samples.time.length - 1; sample++) {
      // The clock of the moment in front must be past everything before the slice, or an older reading would decide it.
      if (samples.time[sample - 1]! < previousTime || !startsDistanceStep(samples, sample)) continue;
      return {
        slice, time: samples.time[sample]!,
        firstFrame: firstPacketIndex + samples.frame[sample - 1]! + 1,
        momentEnd: firstPacketIndex + samples.frame[sample]! + 1,
      };
    }
  }
  return null;
}

/** Cuts near equally long parts. `sliceEnds` holds the replay time at the end of every slice. */
async function findCuts(input: ReplayPartsInput, source: LapSliceSource, sliceEnds: readonly number[], options: ReplaySampleOptions): Promise<ReplayPartCut[]> {
  const duration = sliceEnds.at(-1)!;
  const partSeconds = Math.max(duration / TARGET_PARTS, SHORTEST_PART_SECONDS);
  const clockGoesBack = source.index.facts.largestClockRollback !== 0;
  const cuts: ReplayPartCut[] = [];
  let partStart = 0;
  for (let slice = 1; slice < sliceEnds.length; slice++) {
    const previousTime = sliceEnds[slice - 1]!, nextTime = sliceEnds[slice]!;
    // Slices are as long as the driver was slow; end a part at the edge nearest to its planned end.
    if (previousTime - partStart < partSeconds && partStart + partSeconds - previousTime > nextTime - partStart - partSeconds) continue;
    if (duration - previousTime < partSeconds / 2) break;
    const cut = await findCut(input, source, slice, clockGoesBack ? previousTime : -Infinity, options);
    if (!cut) continue;
    cuts.push(cut);
    partStart = cut.time;
  }
  return cuts;
}

function partRanges(cuts: readonly ReplayPartCut[], startSeconds: number, endSeconds: number, frameCount: number): ReplayPartRange[] {
  const starts = [{ firstFrame: 0, time: startSeconds }, ...cuts];
  return starts.map(({ firstFrame, time }, part) => {
    const next = starts[part + 1];
    return { firstFrame, frameCount: (next?.firstFrame ?? frameCount) - firstFrame, startSeconds: time, endSeconds: next?.time ?? endSeconds };
  });
}

/** Null when the lap has to be read whole. */
export async function layOutSlicedLap(input: ReplayPartsInput, source: LapSliceSource): Promise<ReplayPartsLayout | null> {
  const { gameId, facts } = source.index;
  const latest = latestReadings(source);
  if (!latest || latest.length < 2) return null;
  const packets = await readLapSlicePackets(source, 0, 0);
  if (packets.length <= MAX_CARRIED_FRAMES + 1) return null;

  const opening = readSampleFrames(input.lapId, input.source, packets);
  const clock = measureReplayClock(opening);
  if (clock.origin === null) return null;
  const packetTimes = gameId === "ams2" ? await recordedPacketTimes(source) : [];
  if (!packetTimes) return null;
  const maximumGapSeconds = replayGapSeconds(gameId, () => packetTimes);
  const { distanceOrigin, time } = collectReplaySamples(opening, { clock, maximumGapSeconds });
  if (distanceOrigin === null || time.length === 0) return null;

  const { origin } = clock;
  const sliceEnds = latest.map((reading) => reading - origin);
  const duration = sliceEnds.at(-1)!;
  if (heldChannels(gameId, input.semanticIds).some(({ staleAfterMs }) => staleAfterMs > LONGEST_LEAD_IN_MS && duration * 1000 > staleAfterMs)) return null;
  const cuts = await findCuts(input, source, sliceEnds, { clock, maximumGapSeconds, distanceOrigin });
  if (cuts.length === 0) return null;

  return {
    frameCount: facts.packetCount, requestedSemanticIds: input.semanticIds,
    sectorTimes: input.meta.sectorTimes ?? null, sectorStarts: nativeSectorStarts(gameId, packets[0]) ?? null,
    maximumGapSeconds: maximumGapSeconds ?? null, parts: partRanges(cuts, time[0]!, duration, facts.packetCount),
    sliced: { fileIdentity: source.fileIdentity, clock, distanceOrigin, cuts },
  };
}
