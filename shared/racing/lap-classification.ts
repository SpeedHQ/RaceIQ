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

export function isCoachingPaceLap(lap: { isValid: boolean; classification?: LapClassification | null; experimentExcluded?: boolean | null; lapTime: number }): boolean {
  return !lap.experimentExcluded && lap.lapTime > 0 && (lap.isValid ? isPaceLap(lap.classification) : lap.classification === "pace");
}
