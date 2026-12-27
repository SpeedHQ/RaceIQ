import { SessionTimeLossRoute } from "@raceiq/session-analyse/ui";
import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/$gameid/sessions/$sessionId/analyse/time-loss")({
  beforeLoad: ({ params, search }) => {
    if (search.laps != null || search.primary != null) {
      throw redirect({ to: "/$gameid/sessions/$sessionId/analyse/time-loss", params, search: { ...search, laps: undefined, primary: undefined }, hash: true, replace: true });
    }
  },
  component: SessionTimeLossRoute,
});
