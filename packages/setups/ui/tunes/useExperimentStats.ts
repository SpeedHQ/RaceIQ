import { useMemo } from "react";
import { isPitCycleLap } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { ExperimentLapMetric, ExperimentVersion } from "../../contracts";
import { groupExperimentLaps, mergeExperimentLaps } from "./experiment-laps";

type LapPool = {
  allLaps: LapMeta[];
  liveSessionLaps: LapMeta[];
  lapMetrics: ExperimentLapMetric[];
  tests: ExperimentVersion[];
  experimentId: number;
};

const isValidTimedLap = (lap: LapMeta) => lap.isValid && lap.lapTime > 0;
const average = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

function bestAndAverage(laps: LapMeta[]) {
  const times = laps.map((lap) => lap.lapTime);
  return { best: times.length ? Math.min(...times) : null, average: average(times) };
}

/** Groups an experiment's laps by version and rolls up the figures the workspace shows. */
export function useExperimentStats({ allLaps, liveSessionLaps, lapMetrics, tests, experimentId }: LapPool) {
  // Persisted membership is authoritative when live metadata overlaps it.
  const sessionLapPool = useMemo(() => mergeExperimentLaps(allLaps, liveSessionLaps, experimentId), [allLaps, liveSessionLaps, experimentId]);

  // Server-derived per-lap metrics (fuel/lap + worst-tyre wear),
  // keyed by lap id for the table + the session Fuel/lap card.
  const metricsById = useMemo(() => {
    const m = new Map<number, ExperimentLapMetric>();
    for (const entry of lapMetrics) m.set(entry.lapId, entry);
    return m;
  }, [lapMetrics]);

  // Test membership follows the server stamp, not creation time or current HEAD.
  // Outlaps/inlaps/pit laps carry no tuning signal — excluded outright from
  // grouping, counts, and aggregates below.
  const experimentLapPool = useMemo(() => sessionLapPool.filter((l) => isPaceLap(l.classification) && !isPitCycleLap(l)), [sessionLapPool]);

  const lapsByTest = useMemo(() => groupExperimentLaps(experimentLapPool, tests), [experimentLapPool, tests]);

  // Session-wide stat rollups (hide a card when its value is unavailable).
  const validLaps = useMemo(() => experimentLapPool.filter(isValidTimedLap), [experimentLapPool]);
  const driveTime = experimentLapPool.reduce((s, l) => s + (l.lapTime > 0 ? l.lapTime : 0), 0);
  // Session Fuel/lap: average over the session's laps that have a real fuel
  // metric. null (card hidden) when none do — never a fabricated 0.
  const fuelVals = useMemo(() => experimentLapPool.map((l) => metricsById.get(l.id)?.fuelPerLap).filter((v): v is number => v != null), [experimentLapPool, metricsById]);
  // Best setup = the tune test with the fastest single valid lap.
  const bestTest = useMemo(() => {
    let best: { test: ExperimentVersion; lapTime: number } | null = null;
    for (const t of tests) {
      const laps = (lapsByTest.get(t.id) ?? []).filter(isValidTimedLap);
      if (!laps.length) continue;
      const lapTime = Math.min(...laps.map((l) => l.lapTime));
      if (!best || lapTime < best.lapTime) best = { test: t, lapTime };
    }
    return best;
  }, [tests, lapsByTest]);

  // Live stint summary (right panel) straight from the telemetry store.
  const liveValid = useMemo(() => liveSessionLaps.filter((l) => isValidTimedLap(l) && isPaceLap(l.classification)), [liveSessionLaps]);

  return {
    lapsByTest,
    metricsById,
    bestTest,
    lapCount: experimentLapPool.length,
    lapTimes: bestAndAverage(validLaps),
    driveTime,
    avgFuel: average(fuelVals),
    liveTimes: bestAndAverage(liveValid),
  };
}

export type ExperimentStats = ReturnType<typeof useExperimentStats>;
