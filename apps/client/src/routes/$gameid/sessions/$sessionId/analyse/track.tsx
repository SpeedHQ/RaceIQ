import { SessionTrackRoute } from "@raceiq/session-analyse/ui";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/$gameid/sessions/$sessionId/analyse/track")({
  component: SessionTrackRoute,
});
