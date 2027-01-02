export const LAP_CLASSIFICATIONS = [
  "pace",
  "out_lap",
  "in_lap",
  "pit_lap",
  "grid_start",
  "caution",
  "reset",
] as const;

export type LapClassification = (typeof LAP_CLASSIFICATIONS)[number];

/** Legacy null categories remain pace-eligible until evidence is available. */
export function isPaceLap(classification: LapClassification | null | undefined): boolean {
  return classification == null || classification === "pace";
}

export const TRACK_LIMITS_REASON = "track limits";

/** A whole lap that only broke track limits still shows the pace and the handling. */
export function isWholeLap(lap: { isValid: boolean; invalidReason?: string | null }): boolean {
  return lap.isValid || lap.invalidReason === TRACK_LIMITS_REASON;
}

/** Laps that show how the driver drives, also when track limits made them invalid. */
export function isDrivenPaceLap(lap: { isValid: boolean; invalidReason?: string | null; classification?: LapClassification | null }): boolean {
  return isWholeLap(lap) && isPaceLap(lap.classification);
}

export function isCoachingPaceLap(lap: { isValid: boolean; classification?: LapClassification | null; experimentExcluded?: boolean | null; lapTime: number }): boolean {
  return !lap.experimentExcluded && lap.lapTime > 0 && (lap.isValid ? isPaceLap(lap.classification) : lap.classification === "pace");
}
