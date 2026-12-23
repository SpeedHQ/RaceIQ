import { classifyPitCycleLap, type PitCycleReason } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { carriedLapFrames } from "@raceiq/analysis-core/racing/laps/lap-clock";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

/** True when Kunos capture attached after current lap timing had begun. */
export function kunosFirstPacketIsMidLap(packet: TelemetryPacket): boolean {
  return (packet.gameId === "acc" || packet.gameId === "ac-evo") && packet.CurrentLap > 5;
}
/** Shortest lap clock reading that proves a completed lap rather than a pit or restart prefix. */
export const KUNOS_MIN_COMPLETED_LAP_SECONDS = 30;

/** Largest track fraction a car covers between two frames while wrapping past the line. */
const MAX_LINE_WRAP_GAP = 0.05;

export interface KunosLapResetEvidence {
  timerReset: boolean;
  reportedLapAdvanced: boolean;
  reportedLastLapFresh: boolean;
  /** AC EVO race opener: the lap clock stays at zero until just before the first line crossing, so only the reported lap closes it. */
  untimedLapReported: boolean;
}

/** Classify existing Kunos timer-reset evidence without owning detector state. */
export function getKunosLapResetEvidence(
  previous: TelemetryPacket,
  packet: TelemetryPacket,
  currentLapNumber: number,
): KunosLapResetEvidence {
  const reportedLapAdvanced = (packet.LapNumber ?? currentLapNumber) > currentLapNumber;
  const reportedLastLapFresh = (packet.LastLap ?? 0) > 0 && (packet.LastLap ?? 0) !== (previous.LastLap ?? 0);
  return {
    timerReset: previous.CurrentLap >= 5 && packet.CurrentLap <= 2,
    reportedLapAdvanced,
    reportedLastLapFresh,
    untimedLapReported: packet.gameId === "ac-evo" && previous.CurrentLap < 5 && packet.CurrentLap <= 2 &&
      reportedLapAdvanced && reportedLastLapFresh && packet.LastLap >= KUNOS_MIN_COMPLETED_LAP_SECONDS,
  };
}

/** ACC pit-lane timer reset is a discarded pre-lap prefix, not a completed lap. */
export function isKunosPreLapTimerReset(
  previous: TelemetryPacket,
  evidence: KunosLapResetEvidence,
): boolean {
  return evidence.timerReset &&
    previous.CurrentLap < 30 &&
    !evidence.reportedLapAdvanced &&
    !evidence.reportedLastLapFresh;
}

/** Kunos completed-lap reset thresholds and authoritative timing evidence. */
export function isKunosCompletedLapReset(
  previous: TelemetryPacket,
  evidence: KunosLapResetEvidence,
): boolean {
  return evidence.untimedLapReported || (evidence.timerReset &&
    (previous.CurrentLap >= KUNOS_MIN_COMPLETED_LAP_SECONDS ||
      evidence.reportedLapAdvanced ||
      evidence.reportedLastLapFresh));
}

/** AC EVO track position just past the start/finish line. */
export function kunosJustPastLine(packet: TelemetryPacket): boolean {
  const position = packet.acc?.acEvo?.normalizedCarPosition;
  return position !== undefined && position <= 0.1;
}

/**
 * Track position wrapping past the start/finish line. AC EVO publishes it with
 * the car's position, a few frames before its lap clock resets. A teleport
 * (pit reset) jumps further than a car drives in one frame, or rewinds the clock.
 */
export function kunosCrossesLine(previous: TelemetryPacket, packet: TelemetryPacket): boolean {
  const before = previous.acc?.acEvo?.normalizedCarPosition;
  const after = packet.acc?.acEvo?.normalizedCarPosition;
  return before !== undefined && after !== undefined &&
    before >= 0.9 && after <= 0.1 &&
    1 - before + after <= MAX_LINE_WRAP_GAP &&
    packet.CurrentLap >= previous.CurrentLap;
}


/** Consecutive invalid frames required before treating validity drop as a cut. */
const TRACK_LIMITS_MIN_FRAMES = 2;

/** Classify a Kunos lap cut, preserving inherited invalidity and flicker rules. */
export function classifyKunosTrackLimits(packets: readonly TelemetryPacket[]): "track limits" | null {
  if (packets.length === 0) return null;
  const gameId = packets[0].gameId;
  if (gameId !== "acc" && gameId !== "ac-evo") return null;
  // Frames carried past the line still report the previous lap's validity.
  const start = carriedLapFrames(packets)?.count ?? 0;
  if (packets[start]?.acc?.isValidLap === false) return null;

  let run = 0;
  for (let index = start; index < packets.length; index++) {
    if (packets[index]!.acc?.isValidLap === false) {
      if (++run >= TRACK_LIMITS_MIN_FRAMES) return "track limits";
    } else {
      run = 0;
    }
  }
  return null;
}
/** ACC uses source-reported validity from final completed-lap frame. */
export function resolveAccRecordedLapValidity(
  packets: readonly TelemetryPacket[],
  hasTrigger: boolean,
): boolean | null {
  return packets[packets.length - (hasTrigger ? 2 : 1)]?.acc?.isValidLap ?? null;
}

/**
 * LMU publishes the new `LastLap` some time after the line, so the first packet of the next lap
 * can still carry the previous lap's time. With a full buffer, an unchanged value is stale and the
 * native lap timer peak is used instead.
 */
export function resolveLMULapTime(packets: readonly TelemetryPacket[], firstPacket: TelemetryPacket): number {
  const reported = firstPacket.LastLap;
  if (packets.length <= 30) return reported > 0 ? reported : 0;
  if (reported > 0 && reported !== packets.at(-1)!.LastLap) return reported;
  return packets.reduce((peak, packet) => Math.max(peak, packet.CurrentLap), 0);
}

export function resolveLMUInvalidReason(packets: readonly TelemetryPacket[], completedLapCount = 0): string | null {
  if (packets.some(packet => packet.lmu?.lapInvalidated)) return "game-invalidated";
  if (completedLapCount === 0 && packets[0]?.lmu?.inPits === true) return "incomplete";
  return null;
}
export function classifyLMUPitCycle(packets: readonly TelemetryPacket[], completedLapCount = 0): PitCycleReason | null {
  if (completedLapCount === 0 && packets[0]?.lmu?.inPits === true) return null;
  return classifyPitCycleLap(packets);
}
