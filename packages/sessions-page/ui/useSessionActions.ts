import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { selectionIncludesMotec } from "./helpers";
import { useSessionsPageHost } from "./host";

export function useSessionActions(sessions: SessionMeta[], allLaps: LapMeta[], gameId: ReturnType<ReturnType<typeof useSessionsPageHost>["useGameId"]>) {
  const { queryKeys, patchSessionNotes, exportLapsZip, routePrefixForGameId, m } = useSessionsPageHost();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [exporting, setExporting] = useState(false);
  const runExport = useCallback(
    async (selection: { lapIds?: number[]; sessionIds?: number[] }) => {
      if (selectionIncludesMotec(selection, sessions, allLaps) && !window.confirm(m.sessions_export_motec_whole_session_confirm())) {
        return;
      }
      setExporting(true);
      try {
        await exportLapsZip(selection);
      } catch (error) {
        window.alert(error instanceof Error ? error.message : String(error));
      } finally {
        setExporting(false);
      }
    },
    [allLaps, sessions],
  );
  const analyseSession = useCallback(
    (session: SessionMeta) => {
      if (session.processing.state !== "ready" || !gameId) return;
      const routePrefix = routePrefixForGameId(gameId);
      if (!routePrefix) return;
      void navigate({ to: `/${routePrefix}/sessions/${session.id}/analyse/debrief` as never });
    },
    [gameId, navigate],
  );

  const saveSessionNotes = useCallback(
    (sessionId: number, notes: string) => {
      void patchSessionNotes(sessionId, notes || null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.sessions });
    },
    [queryClient],
  );
  return { exporting, runExport, analyseSession, saveSessionNotes };
}
