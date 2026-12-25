import { createFileRoute } from "@tanstack/react-router";
import { LapAnalyse } from "@/components/analyse/LapAnalyse";
import { AnalyseRoute } from "@raceiq/session-analyse/ui";
import { validateAnalyseSearch } from "@raceiq/session-analyse/contracts";
import { gameIdForRoutePrefix } from "@raceiq/client-platform/routes/game-routes";

function GameAnalyseRoute() {
  const { gameid } = Route.useParams();
  const gameId = gameIdForRoutePrefix(gameid);
  if (!gameId) throw new Error(`Unsupported Analyse route: ${gameid}`);
  return <AnalyseRoute gameId={gameId} LapAnalyse={LapAnalyse} />;
}

export const Route = createFileRoute("/$gameid/sessions/analyse")({
  component: GameAnalyseRoute,
  validateSearch: validateAnalyseSearch,
});
