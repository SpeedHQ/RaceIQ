import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LapResetResult, SessionBoundaryReason, SessionSnapshot } from "./boundaries";

/**
 * Game-owned lap lifecycle rules read by the ordinal engine. Live capture, batch
 * reprocessing, and checkpoint prediction take the same object. An omitted hook
 * uses the generic behavior described on it.
 */
export interface LapLifecyclePolicy {
  /** Outcome of a timer or distance reset within one lap number; defaults to `detectLapReset`. */
  resolveLapReset?(previous: TelemetryPacket, lastLastLap: number, packet: TelemetryPacket): LapResetResult;
  /** Keeps the current session despite this boundary evidence; defaults to starting a new session. */
  continuesSession?(reason: SessionBoundaryReason, session: SessionSnapshot, packet: TelemetryPacket): boolean;
  /** Whether this lap already has its authoritative finish in the session; defaults to never. */
  isRepeatedFinish?(lapNumber: number, completedLaps: ReadonlySet<number>): boolean;
  /** Keeps the open lap through telemetry silence; defaults to flushing it as stale. */
  retainLapOnSilence?: boolean;
  /** Describes pit evidence between two consecutive packets, or null without evidence; defaults to none. */
  pitTransition?(previous: TelemetryPacket, next: TelemetryPacket, raceOffObserved: boolean): string | null;
  /** Running-start rule for timer resets; defaults to the ordinal engine's `isRunningStart`. */
  isRunningStart?(previous: TelemetryPacket, packet: TelemetryPacket): boolean;
  /** Recorded time for a lap that ends without crossing the line, or null to drop it. */
  resolveIncompleteLapTime?(packets: readonly TelemetryPacket[]): number | null;
  /** Packets that make up the driven lap in replay; defaults to every captured packet. */
  replayPackets?(packets: TelemetryPacket[]): TelemetryPacket[];
}
