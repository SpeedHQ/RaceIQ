import { createFileRoute } from "@tanstack/react-router";
import { gameIdForRoutePrefix } from "@raceiq/client-platform/routes/game-routes";
import { RawTelemetryPage } from "../../components/RawTelemetryPage";

export const Route = createFileRoute("/$gameid/raw")({
  component: RawPage,
  beforeLoad: ({ params }) => {
    if (!gameIdForRoutePrefix(params.gameid)) {
      throw new Error(`Unknown game route prefix: ${params.gameid}`);
    }
  },
});

function RawPage() {
  const { gameid } = Route.useParams();
  return <RawTelemetryPage gameId={gameIdForRoutePrefix(gameid)!} />;
}
