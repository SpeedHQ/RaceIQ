import { createFileRoute } from "@tanstack/react-router";
import { ExperimentWorkspace } from "@raceiq/setups/ui";
import { AnalyseTrackPanel } from "@/components/analyse/AnalyseTrackPanel";
import { setupEngineerGameIdForRoutePrefix, validateTuneSearch } from "@raceiq/client-platform/routes/game-routes";

export const Route = createFileRoute("/$gameid/experiments/$experimentId")({
  component: ExperimentWorkspaceRoute,
  validateSearch: validateTuneSearch,
});

function ExperimentWorkspaceRoute() {
  const { gameid, experimentId } = Route.useParams();
  const gameId = setupEngineerGameIdForRoutePrefix(gameid);
  if (!gameId) throw new Error(`Unsupported experiments route: ${gameid}`);
  return <ExperimentWorkspace TrackPanel={AnalyseTrackPanel} gameId={gameId} experimentId={Number(experimentId)} />;
}
