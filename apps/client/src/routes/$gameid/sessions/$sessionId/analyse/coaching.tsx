import { SessionCoachingRoute, supportsCoaching } from "@raceiq/session-analyse/ui";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { gameIdForRoutePrefix } from "@raceiq/client-platform/routes/game-routes";

export const Route = createFileRoute("/$gameid/sessions/$sessionId/analyse/coaching")({
  beforeLoad: ({ params, search }) => {
    const gameId = gameIdForRoutePrefix(params.gameid);
    if (gameId && !supportsCoaching(gameId)) {
      throw redirect({ to: "/$gameid/sessions/$sessionId/analyse/debrief", params, search: true, replace: true });
    }
    if (search.laps != null || search.primary != null) {
      throw redirect({ to: "/$gameid/sessions/$sessionId/analyse/coaching", params, search: { ...search, laps: undefined, primary: undefined }, hash: true, replace: true });
    }
  },
  component: SessionCoachingRoute,
});
