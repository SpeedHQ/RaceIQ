import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import type { SessionEventBoundary, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { useSessionsPageHost } from "./host";

export function useSessionBoundaries(storedSessions: SessionMeta[]) {
  const { queryKeys, patchSessionEventBoundary } = useSessionsPageHost();
  const queryClient = useQueryClient();
  const [pendingBoundaries, setPendingBoundaries] = useState<ReadonlyMap<number, SessionEventBoundary>>(new Map());
  const [boundaryFailed, setBoundaryFailed] = useState(false);
  const sessions = useMemo(
    () => pendingBoundaries.size === 0 ? storedSessions : storedSessions.map((session) => {
      const eventBoundary = pendingBoundaries.get(session.id);
      return eventBoundary ? { ...session, eventBoundary } : session;
    }),
    [storedSessions, pendingBoundaries],
  );
  const changeBoundary = useCallback(
    async (sessionId: number, boundary: SessionEventBoundary) => {
      setBoundaryFailed(false);
      setPendingBoundaries((previous) => new Map(previous).set(sessionId, boundary));
      try {
        const response = await patchSessionEventBoundary(sessionId, boundary);
        if (!response.ok) throw new Error("Failed to change the session event");
        await queryClient.invalidateQueries({ queryKey: queryKeys.sessions });
      } catch {
        setBoundaryFailed(true);
      } finally {
        setPendingBoundaries((previous) => {
          if (previous.get(sessionId) !== boundary) return previous;
          const next = new Map(previous);
          next.delete(sessionId);
          return next;
        });
      }
    },
    [patchSessionEventBoundary, queryClient, queryKeys],
  );
  return { sessions, boundaryFailed, changeBoundary };
}
