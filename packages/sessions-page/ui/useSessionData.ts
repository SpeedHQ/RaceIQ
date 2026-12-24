import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { groupLapsBySession } from "./helpers";
import { useSessionsPageHost } from "./host";
import { useSessionBoundaries } from "./useSessionBoundaries";

export function useSessionData() {
  const { useLaps, useSessions, queryKeys, useResolveNames } = useSessionsPageHost();
  const { data: storedSessions = [], isLoading: sessionsLoading, isError: sessionsError } = useSessions();
  const { data: allLaps = [], isLoading: lapsLoading } = useLaps();
  const isLoading = sessionsLoading || lapsLoading;
  const { sessions, boundaryFailed, changeBoundary } = useSessionBoundaries(storedSessions);
  const queryClient = useQueryClient();
  const refreshProcessingStatus = useCallback(() => {
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.sessions }),
      queryClient.invalidateQueries({ queryKey: queryKeys.laps }),
    ]);
  }, [queryClient, queryKeys]);
  const trackIds = useMemo(() => [...new Set(sessions.map((session) => session.trackId).filter((id): id is string => id != null))].sort(), [sessions]);
  const carIds = useMemo(() => [...new Set(sessions.map((session) => session.carId).filter((id): id is string => id != null))].sort(), [sessions]);
  const { data: resolvedNames } = useResolveNames(trackIds, carIds);
  const trackNames = resolvedNames?.trackNames ?? {};
  const lapsBySession = useMemo(() => groupLapsBySession(allLaps), [allLaps]);
  const carNames = resolvedNames?.carNames ?? {};
  const names = useMemo(() => ({ trackNames, carNames }), [trackNames, carNames]);
  return { sessions, allLaps, lapsBySession, trackNames, carNames, names, isLoading, sessionsError, boundaryFailed, changeBoundary, refreshProcessingStatus };
}
