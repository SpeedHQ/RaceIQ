import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { selectionIncludesMotec } from "./helpers";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { patchSessionNotes } from "./rpc";
import { exportLapsZip } from "@raceiq/client-platform/media/lap-export";
import { routePrefixForGameId } from "@raceiq/client-platform/routes/game-routes";
import { m } from "@raceiq/client-platform/messages";

export function useSessionActions(sessions: SessionMeta[], allLaps: LapMeta[], gameId: GameId | null) {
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
