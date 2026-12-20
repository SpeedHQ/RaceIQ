import type { LiveGapTrendData, LiveRiskLevel } from "@raceiq/shared/telemetry/live/gap-trend";

/** Clean only when the source grades risk and the car is not flagged; null when risk is unknown for this car. */
export function carRiskLevel(gapTrend: LiveGapTrendData | null | undefined, carId: string | null | undefined): LiveRiskLevel | null {
  if (!gapTrend || carId === null || carId === undefined) return null;
  const flagged = gapTrend.riskyCars.find((car) => car.carId === carId);
  if (flagged) return flagged.level;
  return gapTrend.riskTracked ? "clean" : null;
}
