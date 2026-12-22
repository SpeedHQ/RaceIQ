import { SessionOverviewRoute } from "@raceiq/session-analyse/ui";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/$gameid/sessions/$sessionId/analyse/overview")({
  component: SessionOverviewRoute,
});
