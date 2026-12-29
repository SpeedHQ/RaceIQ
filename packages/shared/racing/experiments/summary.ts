export interface VersionCornerSummary {
  wearPerLap: number | null;
  coreTempC: number | null;
  pressurePsi: number | null;
  peakBrakeTempC: number | null;
}

/** Averages over the clean laps of one version, in metric units. Null means the game does not send the value. */
export interface ExperimentVersionSummary {
  versionId: number;
  lapIds: number[];
  bestLapSec: number | null;
  averageLapSec: number | null;
  sectorAveragesSec: number[] | null;
  fuelPerLap: number | null;
  topSpeedMps: number | null;
  corners: Record<"FL" | "FR" | "RL" | "RR", VersionCornerSummary>;
}
