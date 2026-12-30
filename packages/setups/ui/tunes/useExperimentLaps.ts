import { useMemo } from "react";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { type CountedLaps, countedLaps } from "@raceiq/session-analyse/ui";
import { useLaps } from "@raceiq/client-platform/hooks/laps";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import type { ExperimentLapMetric, ExperimentVersion } from "../../contracts";
import { useExperimentLapMetrics } from "../queries/experiments";
import { groupExperimentLaps, mergeExperimentLaps } from "./experiment-laps";

export interface VersionLaps {
  /** Every lap of the version in driving order, also the ones that do not count. */
  laps: LapMeta[];
  counted: CountedLaps;
}

const NO_LAPS: LapMeta[] = [];
const NO_METRICS: ExperimentLapMetric[] = [];
const EMPTY: VersionLaps = { laps: NO_LAPS, counted: countedLaps(NO_LAPS, undefined) };

/** An experiment's laps by version. Membership follows the server stamp, not creation time or the active version. */
export function useExperimentLaps(experimentId: number, tests: ExperimentVersion[]) {
  const { data: allLaps = NO_LAPS } = useLaps();
  const liveLaps = useTelemetryStore((state) => state.sessionLaps);
  const { data: lapMetrics = NO_METRICS } = useExperimentLapMetrics(experimentId);
  const byVersion = useMemo(() => {
    const groups = groupExperimentLaps(mergeExperimentLaps(allLaps, liveLaps, experimentId), tests);
    return new Map([...groups].map(([id, laps]): [number, VersionLaps] => [id, { laps, counted: countedLaps(laps, undefined) }]));
  }, [allLaps, liveLaps, experimentId, tests]);
  const metricsById = useMemo(() => new Map(lapMetrics.map((metric) => [metric.lapId, metric])), [lapMetrics]);
  const bestLapS = useMemo(() => [...byVersion.values()].reduce<number | null>((best, { counted }) => (counted.best && (best == null || counted.best.lapTime < best) ? counted.best.lapTime : best), null), [byVersion]);
  return { of: (versionId: number | null | undefined) => (versionId == null ? undefined : byVersion.get(versionId)) ?? EMPTY, metricsById, bestLapS };
}

export type ExperimentLaps = ReturnType<typeof useExperimentLaps>;
