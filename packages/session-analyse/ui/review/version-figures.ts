import { stintStats } from "@raceiq/analysis-core/racing/laps/stint-stats";
import type { ExperimentVersionSummary, VersionCornerSummary } from "@raceiq/shared/racing/experiments/summary";
import type { CountedLaps } from "./review-laps";
import { CORNERS } from "./SectorRangeBreakdown";

export interface VersionFigures {
  lapCount: number;
  bestS: number | null;
  averageS: number | null;
  sectorsS: readonly number[] | null;
  fuel: number | null;
  worstWear: number | null;
  topSpeedMps: number | null;
  corners: ExperimentVersionSummary["corners"] | null;
  consistency: number | null;
  variationS: number | null;
  spreadS: number | null;
  changePerLapS: number | null;
}

/** What one version did over its counted laps. Null means the value is not available. */
export function versionFigures({ laps }: CountedLaps, summary: ExperimentVersionSummary | undefined): VersionFigures {
  const stats = stintStats(laps);
  const times = laps.map((lap) => lap.lapTime);
  const wear = CORNERS.flatMap((corner) => summary?.corners[corner].wearPerLap ?? []);
  return {
    lapCount: laps.length,
    bestS: summary?.bestLapSec ?? stats.bestS ?? null,
    averageS: summary?.averageLapSec ?? stats.meanS ?? null,
    sectorsS: summary?.sectorAveragesSec ?? null,
    fuel: summary?.fuelPerLap ?? null,
    worstWear: wear.length > 0 ? Math.max(...wear) : null,
    topSpeedMps: summary?.topSpeedMps ?? null,
    corners: summary?.corners ?? null,
    consistency: stats.consistency ?? null,
    variationS: stats.sdS ?? null,
    spreadS: times.length > 1 ? Math.max(...times) - Math.min(...times) : null,
    changePerLapS: stats.degSlopeSPerLap ?? null,
  };
}

export const cornerFigure = (figures: VersionFigures, corner: (typeof CORNERS)[number], key: keyof VersionCornerSummary) => figures.corners?.[corner][key] ?? null;

/** The change from one version to the next, rounded as it is shown. */
export function changeBetween(before: number | null | undefined, after: number | null | undefined, digits: number): number | null {
  return before == null || after == null ? null : Number((after - before).toFixed(digits));
}

export const signed = (value: number, digits: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(digits)}`;

/** Color of a change; `worseWhenHigher` is false for speed. */
export function changeColor(change: number, worseWhenHigher = true): string | undefined {
  if (change === 0) return undefined;
  return change > 0 === worseWhenHigher ? "var(--lap-pace-off-target)" : "var(--lap-pace-on-target)";
}
