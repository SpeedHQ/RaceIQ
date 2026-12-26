import { useMemo } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { computeLapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { useAlignedTelemetry } from "@raceiq/client-platform/hooks/aligned-telemetry";
import { useTrackBoundaries, useTrackCorners } from "@raceiq/client-platform/hooks/track-queries";
import { extractEdges } from "../review/track-map-geometry";

export const sameRoute = (a: LapMeta, b: LapMeta) => a.freeRoamRun?.routeId === b.freeRoamRun?.routeId;

/** Valid timed laps a lap can be compared with, fastest first. Free-roam runs only match runs of the same route. */
export function referenceLaps(laps: readonly LapMeta[], lap: LapMeta): LapMeta[] {
  return laps
    .filter((candidate) => candidate.id !== lap.id && candidate.isValid && candidate.lapTime > 0 && sameRoute(candidate, lap))
    .sort((a, b) => a.lapTime - b.lapTime);
}

export function useLapLoss({ gameId, trackId, routeId, lapId, refId }: {
  gameId: GameId;
  trackId: string | undefined;
  routeId?: string;
  lapId: number;
  refId: number | null;
}) {
  const ids = useMemo(() => (refId == null ? [] : [lapId, refId]), [lapId, refId]);
  const aligned = useAlignedTelemetry(ids, ids.length ? { step: 1 } : null);
  const { data: zones, isLoading: zonesLoading } = useTrackCorners(trackId, gameId);
  const { data: bounds } = useTrackBoundaries(trackId, gameId, routeId);
  const edges = useMemo(() => extractEdges(bounds), [bounds]);
  const loss = useMemo(
    () => (aligned.data && refId != null && !zonesLoading ? computeLapLoss(aligned.data, lapId, refId, zones ?? []) : null),
    [aligned.data, lapId, refId, zones, zonesLoading],
  );
  return { set: aligned.data, failed: aligned.isError, retry: () => void aligned.refetch(), edges, loss };
}
