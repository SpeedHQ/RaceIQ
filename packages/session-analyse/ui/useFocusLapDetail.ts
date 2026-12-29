import { semanticTuneSamplesFromAlignedTrace } from "@raceiq/analysis-core/racing/laps/semantic-tune";
import { useMemo, useState } from "react";
import type { MetricKey } from "./review/SectorRangeBreakdown";
import { tireSnapshotFromAlignedTrace } from "./tire-snapshot";
import type { LapReview } from "./useLapReview";
import { METRICS, buildSectorRanges, tuneMetricsFor } from "./review/SectorRangeBreakdown";
import { useLapIssues } from "@raceiq/client-platform/hooks/tunes";

export type FocusLapDetail = ReturnType<typeof useFocusLapDetail>;

/** Everything the overview and issue views derive from the focused lap's telemetry. */
export function useFocusLapDetail({ gameId, focusLap, aligned }: LapReview) {
  const selectedTrace = aligned.data?.laps.find((trace) => trace.lapId === focusLap?.id);
  const telemetry = useMemo(
    () => (selectedTrace ? semanticTuneSamplesFromAlignedTrace(selectedTrace, gameId, focusLap?.trackId, aligned.data?.nominalSpanMeters ?? 0) : []),
    [aligned.data, focusLap?.trackId, focusLap?.id, gameId, selectedTrace],
  );
  const sectorTimes = selectedTrace?.sectorTimes
    ? (() => {
        const times = selectedTrace.sectorTimes!;
        const starts = (selectedTrace.sectorStarts ?? []).filter((start) => Number.isFinite(start) && start > 0 && start < 1).slice(0, Math.max(0, times.length - 1));
        const boundaryIndices =
          starts.length === times.length - 1
            ? starts.map((start) => Math.round(start * Math.max(0, telemetry.length - 1)))
            : Array.from({ length: Math.max(0, times.length - 1) }, (_, index) => Math.round(((index + 1) * Math.max(0, telemetry.length - 1)) / times.length));
        return { times, boundaryIndices };
      })()
    : null;
  const sectorCount = sectorTimes?.times.length ?? 3;
  const corners = useMemo(() => (selectedTrace ? tireSnapshotFromAlignedTrace(selectedTrace) : null), [selectedTrace]);
  const metrics = useMemo(() => tuneMetricsFor(telemetry), [telemetry]);
  const [metricKey, setMetricKey] = useState<MetricKey>("tireSurfaceTemp");
  const metric = metrics.find((candidate) => candidate.key === metricKey) ?? metrics[0] ?? METRICS[0];
  const ranges = useMemo(() => buildSectorRanges(telemetry, sectorTimes, metric), [telemetry, sectorTimes, metric]);
  const issuesQuery = useLapIssues(focusLap?.id ?? null);
  return { gameId, lapId: focusLap?.id ?? null, telemetry, sectorTimes, sectorCount, corners, metrics, metric, metricKey, setMetricKey, ranges, issues: issuesQuery.data, issuesQuery };
}
