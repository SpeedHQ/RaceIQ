import { createFileRoute } from "@tanstack/react-router";
import { FreeRoamRoutePage } from "@raceiq/tracks-catalogue/ui";

function SprintRaceRouteRoute() {
  const { routeId } = Route.useParams();
  return <FreeRoamRoutePage kind="sprint-race" routeId={routeId} tab="info" />;
}

export const Route = createFileRoute("/$gameid/tracks/$trackId/sprint-race/$routeId/")({
  component: SprintRaceRouteRoute,
});
