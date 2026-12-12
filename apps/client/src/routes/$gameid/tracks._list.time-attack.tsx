import { createFileRoute } from "@tanstack/react-router";
import { FreeRoamRouteTab } from "@raceiq/tracks-catalogue/ui";

export const Route = createFileRoute("/$gameid/tracks/_list/time-attack")({
  component: () => <FreeRoamRouteTab kind="time-attack" />,
});
