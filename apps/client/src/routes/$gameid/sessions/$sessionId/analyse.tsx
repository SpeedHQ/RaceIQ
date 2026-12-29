import { createFileRoute } from "@tanstack/react-router";
import { type AiPanelHandle, useLapReport } from "@raceiq/assistant-ui/ui";
import { useRef } from "react";
import { AnalyseAiSidebar } from "@/components/analyse/AnalyseAiSidebar";
import { LapAnalyse } from "@/components/analyse/LapAnalyse";
import { AnalyseRoute, type SessionAiChatProps, SessionProcessingShell } from "@raceiq/session-analyse/ui";
import type { GameId } from "@raceiq/shared/games/ids";
import { validateAnalyseSearch } from "@raceiq/session-analyse/contracts";
import { gameIdForRoutePrefix } from "@raceiq/client-platform/routes/game-routes";
import { useSessions } from "@raceiq/client-platform/hooks/session-queries";
import { useTrackSectors } from "@raceiq/client-platform/hooks/track-queries";

function SessionAiChat({ lapId, trackId, trackName, carName, headerTarget }: SessionAiChatProps) {
  const aiPanelRef = useRef<AiPanelHandle>(null);
  const report = useLapReport(lapId);
  const track = useTrackSectors(trackId).data as { segments?: { name: string }[] } | undefined;
  return (
    <AnalyseAiSidebar lapId={lapId} trackName={trackName} carName={carName} segments={track?.segments ?? null} headerTarget={headerTarget}
      aiPanelRef={aiPanelRef} onClearReport={() => void report.remove()} onReportCleared={report.forget} />
  );
}

function GameSessionAnalyseRoute() {
  const { gameid, sessionId } = Route.useParams();
  const gameId = gameIdForRoutePrefix(gameid);
  if (!gameId) throw new Error(`Unsupported Analyse route: ${gameid}`);
  return <SessionAnalyseReadiness gameId={gameId} sessionId={Number(sessionId)} />;
}

function SessionAnalyseReadiness({ gameId, sessionId }: { gameId: GameId; sessionId: number }) {
  const sessions = useSessions();
  if (sessions.isError) {
    return (
      <SessionProcessingShell
        error={sessions.error instanceof Error ? sessions.error.message : String(sessions.error)}
        onRefresh={() => void sessions.refetch()}
      />
    );
  }
  if (sessions.data === undefined) return <SessionProcessingShell loading />;
  const session = sessions.data.find((candidate) => candidate.id === sessionId);
  if (!session) return <AnalyseRoute gameId={gameId} sessionId={sessionId} LapAnalyse={LapAnalyse} AiChat={SessionAiChat} />;
  if (session.processing.state !== "ready") {
    return <SessionProcessingShell processing={session.processing} onRefresh={() => void sessions.refetch()} />;
  }
  return <AnalyseRoute gameId={gameId} sessionId={sessionId} LapAnalyse={LapAnalyse} AiChat={SessionAiChat} />;
}

export const Route = createFileRoute("/$gameid/sessions/$sessionId/analyse")({
  component: GameSessionAnalyseRoute,
  validateSearch: validateAnalyseSearch,
});
