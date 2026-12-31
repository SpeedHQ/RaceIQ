import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryParser } from "@raceiq/shared/telemetry/parser";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { classifyLapCategory } from "@raceiq/analysis-core/racing/laps/classification";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import { classifyPitCycleLap, PIT_CYCLE_REASONS, type PitCycleReason } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { carriedLapFrames } from "@raceiq/analysis-core/racing/laps/lap-clock";
import { OrdinalDetectorEngine } from "./ordinal-engine";
import { KunosDetectorEngine, type KunosLapCapture } from "./kunos-engine";
import { IRacingDetectorEngine } from "./iracing-engine";
import { mergePitCycleReason, assessLapRecording, DEFAULT_LAP_DETECTOR_POLICY, type LapDetectorPolicy, type LapQualityResult } from "./lap-policy";
import { classifyKunosTrackLimits, resolveAccRecordedLapValidity } from "./kunos-policy";
import { computeLapSectors, type SectorComputationOptions } from "./sectors";

const asPitCycleReason = (reason: string | null): PitCycleReason | null =>
  reason && (PIT_CYCLE_REASONS as readonly string[]).includes(reason) ? reason as PitCycleReason : null;

export interface TelemetryBatchFrame { data: Buffer; rawByteOffset?: number; timestampMs?: number; frameTimeMs?: number }
export interface TelemetryBatchBootstrap {
  type: "parser-bootstrap";
  gameId: GameId;
  formatVersion: number;
  payload: Uint8Array;
  completeLapStart?: boolean;
}
export type TelemetryBatchInput = TelemetryBatchFrame | TelemetryBatchBootstrap | { type: "segment-context"; completeLapStart?: boolean } | { type: "segment-context-end" } | { type: "segment-boundary" };
interface TelemetryBatchLap {
  timingSource?: "native" | "derived-boundary" | null;
  classification: LapClassification | null;
  sessionKey: number; lapNumber: number; lapTime: number; packets: readonly TelemetryPacket[];
  sectors: number[] | null; valid: boolean; invalidReason: string | null;
  byteOffset: number | null; frameCount: number; complete: boolean;
}
interface TelemetryBatchSession {
  sessionKey: number; gameId: GameId; carId: string; trackId: string;
  sessionUID?: string;
}
export interface TelemetryBatchResult {
  sessions: TelemetryBatchSession[];
  laps: TelemetryBatchLap[];
  /** Source lap/session lifecycles, including detector-suppressed partials; excludes parser context and a lone zero-time finish trigger. */
  logicalLapCount: number;
}
export interface TelemetryBatchOptions<State = unknown> {
  parser: Pick<TelemetryParser<State>, "createParserState" | "tryParse" | "restoreParserCheckpoint" | "invalidateDriverEvidence">;
  now?: () => number;
  policies?: Partial<Record<GameId, LapDetectorPolicy>>;
  sectors?: SectorComputationOptions["sectors"];
}

function kunosInvalidReason(capture: KunosLapCapture, pitReason: PitCycleReason | null, recordedValidity: boolean | null, quality: LapQualityResult, trackLimitReason: string | null): string | null {
  if (capture.invalidReason) return capture.invalidReason;
  if (capture.silent) return "incomplete at end of input";
  if (pitReason === "pit lap") return pitReason;
  if (recordedValidity === false) return "game reported invalid";
  return quality.valid ? trackLimitReason : quality.reason;
}

/** AC Evo leaves pit-cycle laps open; a full pit lap is invalid in every Kunos game. */
function kunosLapVerdict(gameId: GameId, capture: KunosLapCapture) {
  const pitReason = classifyPitCycleLap(capture.packets);
  const pitCycleInvalid = pitReason === "pit lap";
  const recordedValidity = gameId === "acc" ? resolveAccRecordedLapValidity(capture.packets, capture.trigger !== undefined) : null;
  const quality = assessLapRecording(capture.packets, capture.lapTime, { closed: !(pitCycleInvalid || gameId === "ac-evo" && pitReason !== null) });
  const classification = classifyLapCategory(capture.packets, pitReason, capture.trigger, quality.valid);
  const trackLimitReason = gameId === "ac-evo" && quality.valid && !pitCycleInvalid ? classifyKunosTrackLimits(capture.packets) : null;
  const valid = !capture.silent && !capture.invalidReason && !pitCycleInvalid && recordedValidity !== false && quality.valid && !trackLimitReason;
  return { valid, reason: kunosInvalidReason(capture, pitReason, recordedValidity, quality, trackLimitReason), classification };
}

/** Everything one segment remembers between frames. Created once per segment and changed in place. */
interface SegmentState<State> {
  parserState: State;
  inContext: boolean;
  nextRecordOrdinal: number;
  sessionKey: number;
  readonly firstResultLap: number;
  observedLogicalLaps: number;
  previousPacket: TelemetryPacket | null;
  boundaryTail: boolean;
  packetOrder: number;
  groupStartOrder: number;
  openingGroupLength: number;
  completionOrder: number;
  completeLapCount: number;
  latestCompleteOrder: number | null;
  latestCompletionTailStart: number | null;
  flushing: boolean;
}

type SegmentDetector =
  | { kunos: KunosDetectorEngine; iracing: null; ordinal: null }
  | { kunos: null; iracing: IRacingDetectorEngine | null; ordinal: OrdinalDetectorEngine };

type BatchParser<State> = TelemetryBatchOptions<State>["parser"];

function acceptSegmentMarker<State>(segment: SegmentState<State>, gameId: GameId, parser: BatchParser<State>, input: Exclude<TelemetryBatchInput, TelemetryBatchFrame>): void {
  if (input.type === "parser-bootstrap") {
    if (input.gameId !== gameId || input.formatVersion !== 1) throw new Error(`Parser bootstrap does not match game/version for ${gameId}`);
    if (!parser.restoreParserCheckpoint) throw new Error(`Parser checkpoint restore unavailable for ${gameId}`);
    segment.parserState = parser.restoreParserCheckpoint(segment.parserState, input.payload);
    parser.invalidateDriverEvidence?.(segment.parserState);
  }
  segment.inContext = input.type === "segment-context";
}

/** Context frames only prime the parser, so they return no packet and take no record number. */
function parseSegmentFrame<State>(segment: SegmentState<State>, parser: BatchParser<State>, input: TelemetryBatchFrame): TelemetryPacket | null {
  const packet = parser.tryParse(input.data, segment.parserState, input.timestampMs);
  if (segment.inContext) return null;
  segment.nextRecordOrdinal++;
  return packet;
}

/** Counts a logical lap when this packet leaves the lap or session of the previous one. */
function trackLogicalLap<State>(segment: SegmentState<State>, packet: TelemetryPacket): void {
  const { previousPacket, packetOrder } = segment;
  if (!previousPacket) return;
  const changedSession = previousPacket.sessionUID !== packet.sessionUID || previousPacket.carId !== packet.carId || previousPacket.trackId !== packet.trackId;
  if (!changedSession && previousPacket.LapNumber === packet.LapNumber) {
    // Any additional native observation after a finish trigger belongs to
    // the next logical lap, even below the detector persistence threshold.
    segment.boundaryTail = false;
    return;
  }
  const endedAtCompletion = segment.latestCompletionTailStart === segment.groupStartOrder && segment.latestCompleteOrder === packetOrder - 1;
  if (!segment.boundaryTail && !endedAtCompletion) segment.observedLogicalLaps++;
  if (segment.groupStartOrder === 0 && !changedSession) segment.openingGroupLength = packetOrder;
  segment.groupStartOrder = packetOrder;
  segment.boundaryTail = !changedSession && packet.CurrentLap === 0;
}

function acceptSegmentPacket<State>(segment: SegmentState<State>, gameId: GameId, packet: TelemetryPacket, frameTimeMs: number | undefined): void {
  segment.packetOrder++;
  segment.completionOrder = segment.packetOrder;
  trackLogicalLap(segment, packet);
  segment.previousPacket = packet;
  if (frameTimeMs === undefined) return;
  (packet.extendedRaceIQ ??= {}).frameTimeMs = frameTimeMs;
  if (gameId === "acc" || gameId === "ac-evo") packet.TimestampMS = frameTimeMs;
}

function settleKunosFrame(kunos: KunosDetectorEngine, startingSession: boolean, rawByteOffset: number | undefined): void {
  if (startingSession && rawByteOffset !== undefined) kunos.setCurrentLapByteOffset(rawByteOffset);
  kunos.drainOwnershipTransitions();
}

async function flushDetector(detector: SegmentDetector): Promise<void> {
  if (detector.kunos) { await detector.kunos.flushIncompleteLap(); await detector.kunos.finalize(); }
  else if (detector.iracing) { await detector.iracing.flushIncompleteLap(); await detector.iracing.finalizeCurrentSession(); }
  else { await detector.ordinal.flushIncompleteLap(); await detector.ordinal.finalizeCurrentSession(); }
}

function segmentLogicalLaps<State>(segment: SegmentState<State>, recordedLaps: number): number {
  const { latestCompleteOrder, packetOrder } = segment;
  const endsAtCompletion = segment.latestCompletionTailStart === segment.groupStartOrder && latestCompleteOrder === packetOrder;
  if (segment.previousPacket && !segment.boundaryTail && !endsAtCompletion) segment.observedLogicalLaps++;
  const hasPostCompletionTelemetry = latestCompleteOrder !== null && latestCompleteOrder < packetOrder;
  return Math.max(
    segment.observedLogicalLaps,
    recordedLaps,
    hasPostCompletionTelemetry ? segment.completeLapCount + 1 : 0,
  );
}

/** Borrow caller-framed buffers and use the same native detector engines as live processing.
 * Context primes only the parser; segment boundaries recreate parser and detector state.
 * Checkpoint payload validation remains game-owned. Bootstrap never counts as telemetry.
 */
export async function processTelemetryBatch<State>(gameId: GameId, frames: readonly TelemetryBatchInput[], options: TelemetryBatchOptions<State>): Promise<TelemetryBatchResult> {
  const result: TelemetryBatchResult = { sessions: [], laps: [], logicalLapCount: 0 };
  let nextSessionKey = 0;
  const yieldToCommands = () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 0);
    return promise;
  };
  const now = options.now ?? (() => 1);
  const policy = options.policies?.[gameId] ?? DEFAULT_LAP_DETECTOR_POLICY;
  const sessionFromPacket = (p: TelemetryPacket): TelemetryBatchSession => {
    const value: TelemetryBatchSession = { sessionKey: ++nextSessionKey, gameId, carId: p.carId, trackId: p.trackId };
    if (p.sessionUID !== undefined) value.sessionUID = p.sessionUID;
    result.sessions.push(value);
    return value;
  };

  const recordLap = (segment: SegmentState<State>, lapNumber: number, lapTime: number, lapPackets: readonly TelemetryPacket[], valid: boolean, reason: string | null, byteOffset: number | null, frameCount: number, complete: boolean, classification: LapClassification | null = null, nextLapPacket?: TelemetryPacket) => {
    const timingSource = complete && nextLapPacket ? policy.timingSource?.(lapPackets, nextLapPacket) ?? null : null;
    const sectors = complete && timingSource !== "derived-boundary" ? computeLapSectors(lapPackets.at(-1)?.trackId ?? "", gameId, lapPackets, lapTime, { ...(options.sectors ? { sectors: options.sectors } : {}), policy, nextLapPacket }) : null;
    result.laps.push({ timingSource, sessionKey: segment.sessionKey, lapNumber, lapTime, packets: lapPackets, sectors, valid: valid && !reason, invalidReason: reason, classification, byteOffset, frameCount, complete });
    if (complete) {
      segment.completeLapCount++;
      segment.latestCompleteOrder = segment.completionOrder;
      segment.latestCompletionTailStart = segment.previousPacket && segment.previousPacket.LapNumber !== lapNumber ? segment.groupStartOrder : null;
    }
  };

  const createKunosEngine = (segment: SegmentState<State>) => new KunosDetectorEngine({
    createSession: async p => { segment.sessionKey = sessionFromPacket(p).sessionKey; },
    backfillSessionIdentifiers: p => {
      const session = result.sessions.at(-1);
      if (!session) return;
      if (!session.carId && p.carId) session.carId = p.carId;
      if (!session.trackId && p.trackId) session.trackId = p.trackId;
    },
    isPitOnly: packets => classifyPitCycleLap(packets) === "pit lap",
    emitLap: async (capture: KunosLapCapture) => {
      const { valid, reason, classification } = kunosLapVerdict(gameId, capture);
      // Frames past the previous line open this lap under the old lap number; they are not a lap of their own.
      if (segment.openingGroupLength > 0 && result.laps.length === segment.firstResultLap && carriedLapFrames(capture.packets)?.count === segment.openingGroupLength) segment.observedLogicalLaps--;
      recordLap(segment, capture.lapNumber, capture.lapTime, capture.packets, valid, reason, capture.byteOffset, capture.byteOffset === null ? 0 : capture.frameCount, !capture.silent, classification);
    },
  });

  const createOrdinalEngine = (segment: SegmentState<State>): OrdinalDetectorEngine => {
    const ordinal: OrdinalDetectorEngine = new OrdinalDetectorEngine({
      now,
      createSession: async p => {
        segment.sessionKey = sessionFromPacket(p).sessionKey;
        return {
          carId: p.carId, trackId: p.trackId, gameId,
          ...(p.sessionUID === undefined ? {} : { sessionUID: p.sessionUID }),
        };
      },
      finalizeLap: async (packet, s) => {
        const time = policy.resolveLapTime(s.lapBuffer, packet);
        if (time < 10) return false;
        ordinal.trimRunningStartPackets();
        const pitReason = mergePitCycleReason(asPitCycleReason(s.currentPitCycleReason), policy.classifyPitCycle(s.lapBuffer, s.completedLapCount));
        const timingSource = policy.timingSource?.(s.lapBuffer, packet) ?? null;
        const detectedCategory = timingSource === "derived-boundary" ? "pace" : classifyLapCategory(s.lapBuffer, pitReason, undefined, true);
        const q = assessLapRecording(s.lapBuffer, time, { closed: !pitReason && detectedCategory !== "grid_start" });
        const policyReason = policy.invalidReason?.(s.lapBuffer, s.completedLapCount, packet) ?? null;
        const classification = policyReason === "incomplete" || (timingSource !== "derived-boundary" && detectedCategory === "pace" && !q.valid) ? null : detectedCategory;
        const reason = s.invalidReason ?? policyReason ?? (!q.valid ? q.reason : null);
        recordLap(segment, s.lapNumber, time, s.lapBuffer, s.lapIsValid && !policyReason && q.valid, reason, s.lapByteOffset, s.lapByteOffset === null ? 0 : s.lapFrameCount, true, classification, packet);
        return true;
      },
      finalizeIncompleteLap: async (s, time) => {
        const classifyIncomplete = policy.classifyIncompletePitCycle;
        const pitReason = classifyIncomplete ? mergePitCycleReason(asPitCycleReason(s.currentPitCycleReason), classifyIncomplete(s.lapBuffer)) : null;
        const classification = pitReason ? classifyLapCategory(s.lapBuffer, pitReason, undefined, false) : null;
        recordLap(segment, s.lapNumber, time, s.lapBuffer, false, s.invalidReason ?? "incomplete at end of input", s.lapByteOffset, s.lapByteOffset === null ? 0 : s.lapFrameCount, false, classification);
      },
      finalizeStaleLap: async (time, complete, _silence, s) => {
        if (complete) ordinal.trimRunningStartPackets();
        const pitReason = complete ? mergePitCycleReason(asPitCycleReason(s.currentPitCycleReason), policy.classifyPitCycle(s.lapBuffer, s.completedLapCount)) : null;
        const detectedCategory = complete ? classifyLapCategory(s.lapBuffer, pitReason, undefined, true) : null;
        const q = complete ? assessLapRecording(s.lapBuffer, time, { closed: !pitReason && detectedCategory !== "grid_start" }) : { valid: false, reason: "incomplete at end of input" };
        const policyReason = complete ? policy.invalidReason?.(s.lapBuffer, s.completedLapCount) ?? null : null;
        const classification = policyReason === "incomplete" || (detectedCategory === "pace" && !q.valid) ? null : detectedCategory;
        const reason = s.invalidReason ?? policyReason ?? (q.valid ? null : q.reason);
        recordLap(segment, s.lapNumber, time, s.lapBuffer, complete && s.lapIsValid && !policyReason && q.valid, reason, s.lapByteOffset, s.lapByteOffset === null ? 0 : s.lapFrameCount, complete, classification);
      },
      finalizeSession: async () => {},
    }, { bypassPacketRateFilter: true, policy });
    return ordinal;
  };

  const createIRacingEngine = (segment: SegmentState<State>, ordinal: OrdinalDetectorEngine) => new IRacingDetectorEngine({
    now,
    feed: async (packet, offset, order) => {
      // A native timing roll completes at the current source frame. EOF fallback
      // completes at the deferred boundary, not at later incomplete telemetry.
      segment.completionOrder = segment.flushing ? order ?? segment.packetOrder : segment.packetOrder;
      await ordinal.feed(packet, offset);
    },
    flushStaleLap: async () => {},
    finalizeCurrentSession: async () => { await ordinal.flushIncompleteLap(); await ordinal.finalizeCurrentSession(); },
  });

  const createDetector = (segment: SegmentState<State>, completeLapStart: boolean): SegmentDetector => {
    if (gameId === "acc" || gameId === "ac-evo") return { kunos: createKunosEngine(segment), iracing: null, ordinal: null };
    const ordinal = createOrdinalEngine(segment);
    const iracing = gameId === "iracing" ? createIRacingEngine(segment, ordinal) : null;
    if (completeLapStart) iracing?.expectCompleteLapStart();
    return { kunos: null, iracing, ordinal };
  };

  const feedSegment = async (segment: SegmentState<State>, detector: SegmentDetector, start: number, end: number) => {
    const parser = options.parser;
    // Only F1 needs several source records for one packet, so its laps count records instead of packets.
    const countsRecords = gameId === "f1-2025";
    for (let index = start; index < end; index++) {
      if ((index - start) % 256 === 255) await yieldToCommands();
      const input = frames[index]!;
      if ("type" in input) {
        acceptSegmentMarker(segment, gameId, parser, input);
        continue;
      }
      const packet = parseSegmentFrame(segment, parser, input);
      if (!packet) continue;
      acceptSegmentPacket(segment, gameId, packet, input.frameTimeMs);
      if (detector.kunos) {
        const startingSession = !detector.kunos.isActive;
        await detector.kunos.feed(packet, input.rawByteOffset);
        settleKunosFrame(detector.kunos, startingSession, input.rawByteOffset);
      } else if (detector.iracing) await detector.iracing.feed(packet, input.rawByteOffset, segment.packetOrder);
      else await detector.ordinal.feed(packet, input.rawByteOffset, countsRecords ? segment.nextRecordOrdinal - 1 : undefined);
    }
  };

  const processSegment = async (start: number, end: number, completeLapStart: boolean) => {
    const segment: SegmentState<State> = {
      parserState: options.parser.createParserState(), inContext: false, nextRecordOrdinal: 0,
      sessionKey: 0, firstResultLap: result.laps.length, observedLogicalLaps: 0, previousPacket: null,
      boundaryTail: false, packetOrder: -1, groupStartOrder: 0, openingGroupLength: 0, completionOrder: -1,
      completeLapCount: 0, latestCompleteOrder: null, latestCompletionTailStart: null, flushing: false,
    };
    const detector = createDetector(segment, completeLapStart);
    await feedSegment(segment, detector, start, end);
    segment.flushing = true;
    await flushDetector(detector);
    result.logicalLapCount += segmentLogicalLaps(segment, result.laps.length - segment.firstResultLap);
  };
  let start = 0;
  let completeLapStart = false;
  for (let index = 0; index < frames.length; index++) {
    if (index % 2048 === 2047) await yieldToCommands();
    const input = frames[index]!;
    if ("type" in input && input.type === "segment-boundary") {
      await processSegment(start, index, completeLapStart);
      start = index + 1;
      completeLapStart = false;
    }
    if ("type" in input && (input.type === "segment-context" || input.type === "parser-bootstrap")) completeLapStart ||= input.completeLapStart === true;
  }
  await processSegment(start, frames.length, completeLapStart);
  return result;
}
