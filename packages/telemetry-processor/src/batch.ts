import { classifyLapCategory } from "@raceiq/analysis-core/racing/laps/classification";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import { ACC_LAP_DETECTOR_POLICY } from "@raceiq/game-acc/lap-policy";
import { AMS2_LAP_DETECTOR_POLICY } from "@raceiq/game-ams2/lap-policy";
import { F1_2025_LAP_DETECTOR_POLICY } from "@raceiq/game-f1-2025/lap-policy";
import { FM_2023_LAP_DETECTOR_POLICY } from "@raceiq/game-fm-2023/lap-policy";
import { IRACING_LAP_DETECTOR_POLICY } from "@raceiq/game-iracing/lap-policy";
import { LMU_LAP_DETECTOR_POLICY } from "@raceiq/game-lmu/lap-policy";
import { RACE_ROOM_LAP_POLICY } from "@raceiq/game-raceroom/lap-policy";
import type { SectorComputationOptions } from "@raceiq/telemetry-core/processor/sectors";
import { computeLapSectors } from "@raceiq/telemetry-core/processor/sectors";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { OrdinalDetectorEngine } from "@raceiq/telemetry-core/processor/ordinal-engine";
import { KunosDetectorEngine, type KunosLapCapture } from "@raceiq/telemetry-core/processor/kunos-engine";
import { IRacingDetectorEngine } from "@raceiq/telemetry-core/processor/iracing-engine";
import { mergePitCycleReason, assessLapRecording, DEFAULT_LAP_DETECTOR_POLICY, type LapDetectorPolicy, type LapQualityResult } from "@raceiq/telemetry-core/processor/lap-policy";
import { classifyKunosTrackLimits, resolveAccRecordedLapValidity } from "@raceiq/telemetry-core/processor/kunos-policy";
import { classifyPitCycleLap, PIT_CYCLE_REASONS, type PitCycleReason } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { getGameParser } from "./routing";
const LAP_DETECTOR_POLICIES: Partial<Record<GameId, LapDetectorPolicy>> = {
  "f1-2025": F1_2025_LAP_DETECTOR_POLICY,
  "fm-2023": FM_2023_LAP_DETECTOR_POLICY,
  acc: ACC_LAP_DETECTOR_POLICY,
  iracing: IRACING_LAP_DETECTOR_POLICY,
  ams2: AMS2_LAP_DETECTOR_POLICY,
  lmu: LMU_LAP_DETECTOR_POLICY,
  raceroom: RACE_ROOM_LAP_POLICY,
};

export function batchLapPolicy(gameId: GameId): LapDetectorPolicy {
  return LAP_DETECTOR_POLICIES[gameId] ?? DEFAULT_LAP_DETECTOR_POLICY;
}

const asPitCycleReason = (reason: string | null): PitCycleReason | null =>
  reason && (PIT_CYCLE_REASONS as readonly string[]).includes(reason) ? reason as PitCycleReason : null;

export type TelemetryBatchInput = TelemetryBatchFrame | { type: "segment-context"; completeLapStart?: boolean } | { type: "segment-context-end" } | { type: "segment-boundary" };
export interface TelemetryBatchFrame { data: Buffer; rawByteOffset?: number; timestampMs?: number; frameTimeMs?: number }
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
interface TelemetryBatchResult { sessions: TelemetryBatchSession[]; laps: TelemetryBatchLap[] }
interface TelemetryBatchOptions {
  now?: () => number; policies?: Partial<Record<GameId, LapDetectorPolicy>>;
  sectors?: SectorComputationOptions["sectors"];
}

function kunosInvalidReason(capture: KunosLapCapture, pitReason: PitCycleReason | null, recordedValidity: boolean | null, quality: LapQualityResult, trackLimitReason: string | null): string | null {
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
  const valid = !capture.silent && !pitCycleInvalid && recordedValidity !== false && quality.valid && !trackLimitReason;
  return { valid, reason: kunosInvalidReason(capture, pitReason, recordedValidity, quality, trackLimitReason), classification };
}

/** Process caller-framed complete capture in memory. Input Buffers are borrowed, never copied. */
/** Context records prime parser state only. Segment boundaries finalize current detector lifecycle and recreate parser state. */
export async function processTelemetryBatch(gameId: GameId, frames: readonly TelemetryBatchInput[], options: TelemetryBatchOptions = {}): Promise<TelemetryBatchResult> {
  if (frames.some(input => "type" in input && input.type === "segment-boundary")) {
    const combined: TelemetryBatchResult = { sessions: [], laps: [] };
    let segment: TelemetryBatchInput[] = [];
    let nextSessionKey = 0;
    for (const input of [...frames, { type: "segment-boundary" as const }]) {
      if ("type" in input && input.type === "segment-boundary") {
        const part = await processTelemetryBatch(gameId, segment, options);
        const remap = new Map<number, number>();
        for (const session of part.sessions) {
          const key = ++nextSessionKey;
          remap.set(session.sessionKey, key);
          combined.sessions.push({ ...session, sessionKey: key });
        }
        for (const lap of part.laps) combined.laps.push({ ...lap, sessionKey: remap.get(lap.sessionKey) ?? lap.sessionKey });
        segment = [];
      } else segment.push(input);
    }
    return combined;
  }
  const parser = getGameParser(gameId), parserState = parser.createParserState();
  const parsed: { packet: TelemetryPacket; offset?: number }[] = [];
  // Only F1 needs several source records for one packet, so its laps count records instead of packets.
  const recordOrdinals = gameId === "f1-2025" ? new Map<TelemetryPacket, number>() : null;
  let recordOrdinal = 0;
  let inContext = false;
  let completeLapStart = false;
  for (const input of frames) {
    if ("type" in input) {
      if (input.type === "segment-context") { inContext = true; completeLapStart ||= input.completeLapStart === true; }
      else if (input.type === "segment-context-end") inContext = false;
      else { inContext = false; }
      continue;
    }
    const packet = parser.tryParse(input.data, parserState, input.timestampMs);
    if (inContext) continue;
    if (packet) recordOrdinals?.set(packet, recordOrdinal);
    recordOrdinal++;
    if (packet) {
      if (input.frameTimeMs !== undefined) (packet.extendedRaceIQ ??= {}).frameTimeMs = input.frameTimeMs;
      if (input.frameTimeMs !== undefined && (gameId === "acc" || gameId === "ac-evo")) packet.TimestampMS = input.frameTimeMs;
      parsed.push({ packet, ...(input.rawByteOffset === undefined ? {} : { offset: input.rawByteOffset }) });
    }
  }
  const result: TelemetryBatchResult = { sessions: [], laps: [] };
  let nextSessionKey = 0;
  const now = options.now ?? (() => 1);
  const policy = options.policies?.[gameId] ?? batchLapPolicy(gameId);
  const sessionFromPacket = (p: TelemetryPacket): TelemetryBatchSession => {
    const value: TelemetryBatchSession = { sessionKey: ++nextSessionKey, gameId, carId: p.carId, trackId: p.trackId };
    if (p.sessionUID !== undefined) value.sessionUID = p.sessionUID;
    return value;
  };
  const push = (sessionKey: number, lapNumber: number, lapTime: number, lapPackets: readonly TelemetryPacket[], valid: boolean, reason: string | null, byteOffset: number | null, frameCount: number, complete: boolean, classification: LapClassification | null = null, nextLapPacket?: TelemetryPacket) => {
    const timingSource = complete && nextLapPacket ? policy.timingSource?.(lapPackets, nextLapPacket) ?? null : null;
    const sectors = complete && timingSource !== "derived-boundary" ? computeLapSectors(lapPackets.at(-1)?.trackId ?? "", gameId, lapPackets, lapTime, { ...(options.sectors ? { sectors: options.sectors } : {}), policy, nextLapPacket }) : null;
    result.laps.push({ timingSource, sessionKey, lapNumber, lapTime, packets: lapPackets, sectors, valid, invalidReason: reason, classification, byteOffset, frameCount, complete });
  };
  const offsets = new Map<TelemetryPacket, number>();
  const packets = parsed.map(({ packet, offset }) => { if (offset !== undefined) offsets.set(packet, offset); return packet; });
  if (gameId === "acc" || gameId === "ac-evo") {
    let sessionKey = 0;
    const engine = new KunosDetectorEngine({
      createSession: async p => { const session = sessionFromPacket(p); sessionKey = session.sessionKey; result.sessions.push(session); },
      backfillSessionIdentifiers: p => {
        const session = result.sessions.at(-1);
        if (!session) return;
        if (!session.carId && p.carId) session.carId = p.carId;
        if (!session.trackId && p.trackId) session.trackId = p.trackId;
      },
      isPitOnly: packets => classifyPitCycleLap(packets) === "pit lap",
      emitLap: async (capture: KunosLapCapture) => {
        const { valid, reason, classification } = kunosLapVerdict(gameId, capture);
        push(capture.processorSessionKey || sessionKey, capture.lapNumber, capture.lapTime, capture.packets, valid, reason, capture.byteOffset, capture.byteOffset === null ? 0 : capture.frameCount, !capture.silent, classification);
      },
    });
    for (const p of packets) {
      const offset = offsets.get(p), startingSession = !engine.isActive;
      await engine.feed(p, offset);
      if (startingSession && offset !== undefined) engine.setCurrentLapByteOffset(offset);
    }
    await engine.flushIncompleteLap(); await engine.finalize();
    return result;
  }
  let engine!: OrdinalDetectorEngine;
  engine = new OrdinalDetectorEngine({
    now,
    createSession: async p => {
      const session = sessionFromPacket(p); result.sessions.push(session);
      return {
        carId: p.carId, trackId: p.trackId, gameId,
        ...(p.sessionUID === undefined ? {} : { sessionUID: p.sessionUID }),
      };
    },
    finalizeLap: async (packet, s) => {
      const time = policy.resolveLapTime(s.lapBuffer, packet);
      if (time < 10) return false;
      engine.trimRunningStartPackets();
      const pitReason = mergePitCycleReason(asPitCycleReason(s.currentPitCycleReason), policy.classifyPitCycle(s.lapBuffer, s.completedLapCount));
      const timingSource = policy.timingSource?.(s.lapBuffer, packet) ?? null;
      const detectedCategory = timingSource === "derived-boundary" ? "pace" : classifyLapCategory(s.lapBuffer, pitReason, undefined, true);
      const q = assessLapRecording(s.lapBuffer, time, { closed: !pitReason && detectedCategory !== "grid_start" });
      const policyReason = policy.invalidReason?.(s.lapBuffer, s.completedLapCount, packet) ?? null;
      const classification = policyReason === "incomplete" || (timingSource !== "derived-boundary" && detectedCategory === "pace" && !q.valid) ? null : detectedCategory;
      const reason = s.invalidReason ?? policyReason ?? (!q.valid ? q.reason : null);
      push(s.session!.sessionKey, s.lapNumber, time, s.lapBuffer, s.lapIsValid && !policyReason && q.valid, reason, s.lapByteOffset, s.lapByteOffset === null ? 0 : s.lapFrameCount, true, classification, packet);
      return true;
    },
    finalizeIncompleteLap: async (s, time) => {
      const classifyIncomplete = policy.classifyIncompletePitCycle;
      const pitReason = classifyIncomplete ? mergePitCycleReason(asPitCycleReason(s.currentPitCycleReason), classifyIncomplete(s.lapBuffer)) : null;
      const classification = pitReason ? classifyLapCategory(s.lapBuffer, pitReason, undefined, false) : null;
      push(s.session!.sessionKey, s.lapNumber, time, s.lapBuffer, false, s.invalidReason ?? "incomplete at end of input", s.lapByteOffset, s.lapByteOffset === null ? 0 : s.lapFrameCount, false, classification);
    },
    finalizeStaleLap: async (time, complete, _silence, s) => {
      if (complete) engine.trimRunningStartPackets();
      const pitReason = complete ? mergePitCycleReason(asPitCycleReason(s.currentPitCycleReason), policy.classifyPitCycle(s.lapBuffer, s.completedLapCount)) : null;
      const detectedCategory = complete ? classifyLapCategory(s.lapBuffer, pitReason, undefined, true) : null;
      const q = complete ? assessLapRecording(s.lapBuffer, time, { closed: !pitReason && detectedCategory !== "grid_start" }) : { valid: false, reason: "incomplete at end of input" };
      const policyReason = complete ? policy.invalidReason?.(s.lapBuffer, s.completedLapCount) ?? null : null;
      const classification = policyReason === "incomplete" || (detectedCategory === "pace" && !q.valid) ? null : detectedCategory;
      const reason = s.invalidReason ?? policyReason ?? (q.valid ? null : q.reason);
      push(s.session!.sessionKey, s.lapNumber, time, s.lapBuffer, complete && s.lapIsValid && !policyReason && q.valid, reason, s.lapByteOffset, s.lapByteOffset === null ? 0 : s.lapFrameCount, complete, classification);
    },
    finalizeSession: async () => {},
  }, { bypassPacketRateFilter: true, policy });
  const feed = gameId === "iracing" ? new IRacingDetectorEngine({ now, feed: async (p, o) => engine.feed(p, o), flushStaleLap: async () => {}, finalizeCurrentSession: async () => { await engine.flushIncompleteLap(); await engine.finalizeCurrentSession(); } }) : null;
  if (feed && completeLapStart) feed.expectCompleteLapStart();
  for (const p of packets) { const offset = offsets.get(p); if (feed) await feed.feed(p, offset); else await engine.feed(p, offset, recordOrdinals?.get(p)); }
  if (feed) { await feed.flushIncompleteLap(); await feed.finalizeCurrentSession(); }
  else { await engine.flushIncompleteLap(); await engine.finalizeCurrentSession(); }
  return result;
}
