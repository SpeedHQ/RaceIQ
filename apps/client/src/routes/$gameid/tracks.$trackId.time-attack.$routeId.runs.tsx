import { createFileRoute } from "@tanstack/react-router";
import { FreeRoamRouteScene } from "@raceiq/lap-replay/ui";
import { FreeRoamRoutePage } from "@raceiq/tracks-catalogue/ui";

function TimeAttackRouteRunsRoute() {
  const { routeId } = Route.useParams();
  return <FreeRoamRoutePage kind="time-attack" routeId={routeId} tab="runs" FreeRoamRouteScene={FreeRoamRouteScene} />;
}

export const Route = createFileRoute("/$gameid/tracks/$trackId/time-attack/$routeId/runs")({
  component: TimeAttackRouteRunsRoute,
});
