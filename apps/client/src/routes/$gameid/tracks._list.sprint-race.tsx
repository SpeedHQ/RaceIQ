import { createFileRoute } from "@tanstack/react-router";
import { FreeRoamRouteTab } from "@raceiq/tracks-catalogue/ui";

export const Route = createFileRoute("/$gameid/tracks/_list/sprint-race")({
  component: () => <FreeRoamRouteTab kind="sprint-race" />,
});
