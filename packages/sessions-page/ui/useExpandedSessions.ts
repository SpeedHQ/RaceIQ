import { useCallback, useEffect, useState } from "react";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";

export function useExpandedSessions(sessions: SessionMeta[]) {
  const [expandedSessions, setExpandedSessions] = useState<Set<number>>(new Set());
  useEffect(() => {
    const blockedSessionIds = new Set(sessions.filter((session) => session.processing.state !== "ready").map((session) => session.id));
    if (blockedSessionIds.size === 0) return;
    setExpandedSessions((previous) => {
      if (![...previous].some((id) => blockedSessionIds.has(id))) return previous;
      const next = new Set(previous);
      for (const id of blockedSessionIds) next.delete(id);
      return next;
    });
  }, [sessions]);
  const toggleExpand = useCallback(
    (sessionId: number) => {
      if (sessions.find((session) => session.id === sessionId)?.processing.state !== "ready") return;
      setExpandedSessions((previous) => {
        const next = new Set(previous);
        if (next.has(sessionId)) next.delete(sessionId);
        else next.add(sessionId);
        return next;
      });
    },
    [sessions],
  );
  return { expandedSessions, setExpandedSessions, toggleExpand };
}
