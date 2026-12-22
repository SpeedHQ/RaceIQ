import { SessionCoachingRoute, supportsCoaching } from "@raceiq/session-analyse/ui";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { gameIdForRoutePrefix } from "@/lib/game-routes";

export const Route = createFileRoute("/$gameid/sessions/$sessionId/analyse/coaching")({
  beforeLoad: ({ params }) => {
    const gameId = gameIdForRoutePrefix(params.gameid);
    if (gameId && !supportsCoaching(gameId)) {
      throw redirect({ to: "/$gameid/sessions/$sessionId/analyse", params, search: true, replace: true });
    }
  },
  component: SessionCoachingRoute,
});
