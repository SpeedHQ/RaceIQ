import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import type { SessionCleanupResult } from "@raceiq/shared/racing/sessions/cleanup";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { SessionRun } from "./events";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { invalidateDashboardQueries } from "@raceiq/client-platform/hooks/dashboard";
import { deleteLaps, deleteSessions } from "./rpc";
import type { SessionSelectionEvent } from "./types";

export function useSessionSelection(allLaps: LapMeta[], lapsBySession: Map<number, LapMeta[]>) {
  const queryClient = useQueryClient();
  const [selectedLaps, setSelectedLaps] = useState<Set<number>>(new Set());
  const [selectedSessions, setSelectedSessions] = useState<Set<number>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const toggleRunSelection = useCallback(
    (run: SessionRun) => {
      const adding = !run.sessions.every((session) => selectedSessions.has(session.id));
      const update = (ids: number[]) => (previous: Set<number>) => {
        const next = new Set(previous);
        for (const id of ids) {
          if (adding) next.add(id);
          else next.delete(id);
        }
        return next;
      };
      setSelectedSessions(update(run.sessions.map((session) => session.id)));
      setSelectedLaps(update(run.laps.map((lap) => lap.id)));
    },
    [selectedSessions],
  );
  const toggleSessionSelection = useCallback(
    (sessionId: number, event: SessionSelectionEvent) => {
      event.stopPropagation();
      setSelectedSessions((previous) => {
        const next = new Set(previous);
        const adding = !next.has(sessionId);
        if (adding) next.add(sessionId);
        else next.delete(sessionId);
        const sessionLaps = lapsBySession.get(sessionId) ?? [];
        setSelectedLaps((previousLaps) => {
          const nextLaps = new Set(previousLaps);
          for (const lap of sessionLaps) {
            if (adding) nextLaps.add(lap.id);
            else nextLaps.delete(lap.id);
          }
          return nextLaps;
        });
        return next;
      });
    },
    [lapsBySession],
  );
  const toggleLapSelection = useCallback(
    (lapId: number) =>
      setSelectedLaps((previous) => {
        const next = new Set(previous);
        if (next.has(lapId)) next.delete(lapId);
        else next.add(lapId);
        return next;
      }),
    [],
  );
  const deleteSelected = useCallback(async () => {
    setIsDeleting(true);
    setDeleteError(null);
    try {
      if (selectedSessions.size > 0) {
        const response = await deleteSessions([...selectedSessions]);
        if (!response.ok) throw new Error("Failed to delete selected sessions");
      }
      if (selectedLaps.size > 0) {
        const response = await deleteLaps([...selectedLaps]);
        if (!response.ok) throw new Error("Failed to delete selected laps");
      }
      setSelectedLaps(new Set());
      setSelectedSessions(new Set());
      setConfirmDelete(false);
      await Promise.all([queryClient.invalidateQueries({ queryKey: queryKeys.sessions }), queryClient.invalidateQueries({ queryKey: queryKeys.laps }), queryClient.invalidateQueries({ queryKey: queryKeys.userTunes })]);
      invalidateDashboardQueries();
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsDeleting(false);
    }
  }, [selectedLaps, selectedSessions, queryClient]);
  const completedCleanup = useCallback(
    (result: SessionCleanupResult) => {
      setSelectedSessions((previous) => {
        const next = new Set(previous);
        for (const id of result.cleanedSessionIds) next.delete(id);
        return next;
      });
      setSelectedLaps((previous) => {
        const next = new Set(previous);
        for (const lap of allLaps) if (result.cleanedSessionIds.includes(lap.sessionId)) next.delete(lap.id);
        return next;
      });
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.sessions }),
        queryClient.invalidateQueries({ queryKey: queryKeys.laps }),
        queryClient.invalidateQueries({ queryKey: queryKeys.storageSessions }),
        queryClient.invalidateQueries({ queryKey: queryKeys.cacheStatus }),
        queryClient.invalidateQueries({ queryKey: queryKeys.userTunes }),
      ]);
      invalidateDashboardQueries();
    },
    [allLaps, queryClient],
  );
  const clearSelection = () => {
    setSelectedLaps(new Set());
    setSelectedSessions(new Set());
    setConfirmDelete(false);
    setDeleteError(null);
  };
  return { selectedLaps, setSelectedLaps, selectedSessions, setSelectedSessions, toggleRunSelection, toggleSessionSelection, toggleLapSelection, clearSelection, confirmDelete, setConfirmDelete, isDeleting, deleteError, deleteSelected, completedCleanup };
}
