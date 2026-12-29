import { isPitCycleLap } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import type { LapRejectReason } from "@raceiq/shared/racing/experiments/run";
import { isPaceLap, type LapClassification } from "@raceiq/shared/racing/lap-classification";
import { isPracticeSession } from "@raceiq/shared/racing/sessions/session-type";

export interface RunLapFacts {
  lapTime: number;
  isValid: boolean;
  invalidReason: string | null;
  classification: LapClassification | null;
}

interface VersionLapFacts extends RunLapFacts {
  experimentExcluded: number | null;
  experimentExcludedSource: string | null;
}

const PIT_CLASSIFICATIONS: ReadonlySet<LapClassification> = new Set(["pit_lap", "out_lap", "in_lap"]);
const TIMED_SESSIONS: ReadonlySet<string> = new Set(["time-attack", "time-trial", "hot-stint", "hotlap"]);
const INVALID_REASONS: Record<string, LapRejectReason> = {
  "car reset": "car-reset",
  "track limits": "track-limits",
  incomplete: "incomplete",
  "game reported invalid": "game-invalid",
  "game-invalidated": "game-invalid",
};

export function isSessionTypeAllowed(sessionType: string | null | undefined, allowUnknown: boolean): boolean {
  if (isUnknownSessionType(sessionType)) return allowUnknown;
  return isPracticeSession(sessionType) || TIMED_SESSIONS.has(sessionType!.trim().toLowerCase().replace(/[_ ]+/g, "-"));
}

export function isUnknownSessionType(sessionType: string | null | undefined): boolean {
  const normalized = sessionType?.trim().toLowerCase();
  return !normalized || normalized === "unknown";
}

/** Why a lap is not a clean lap, or null when it is one. Session type is checked separately. */
export function lapRejectReason(lap: RunLapFacts): LapRejectReason | null {
  if (isPitCycleLap({ invalidReason: lap.invalidReason ?? undefined }) || (lap.classification && PIT_CLASSIFICATIONS.has(lap.classification))) return "pit-lap";
  if (!lap.isValid) return (lap.invalidReason ? INVALID_REASONS[lap.invalidReason] : undefined) ?? "unknown";
  if (lap.classification === "reset") return "car-reset";
  if (!isPaceLap(lap.classification)) return "unknown";
  return lap.lapTime > 0 ? null : "incomplete";
}

/** Whether a lap counts for its version. */
export function isCountedLap(lap: VersionLapFacts): boolean {
  return lapRejectReason(lap) === null && !(lap.experimentExcluded && lap.experimentExcludedSource === "manual");
}
