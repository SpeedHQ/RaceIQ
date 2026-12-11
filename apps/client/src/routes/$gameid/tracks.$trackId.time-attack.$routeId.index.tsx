import { createFileRoute } from "@tanstack/react-router";
import { FreeRoamRoutePage } from "@raceiq/tracks-catalogue/ui";

function TimeAttackRouteRoute() {
  const { routeId } = Route.useParams();
  return <FreeRoamRoutePage kind="time-attack" routeId={routeId} tab="info" />;
}

export const Route = createFileRoute("/$gameid/tracks/$trackId/time-attack/$routeId/")({
  component: TimeAttackRouteRoute,
});
