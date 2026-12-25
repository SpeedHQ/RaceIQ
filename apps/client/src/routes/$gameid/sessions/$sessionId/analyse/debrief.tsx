import { SessionDebriefRoute } from "@raceiq/session-analyse/ui";
import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/$gameid/sessions/$sessionId/analyse/debrief")({
  beforeLoad: ({ params, search }) => {
    if (search.laps == null && search.primary == null) return;
    throw redirect({
      to: "/$gameid/sessions/$sessionId/analyse/debrief",
      params,
      search: { ...search, laps: undefined, primary: undefined },
      hash: true,
      replace: true,
    });
  },
  component: SessionDebriefRoute,
});
