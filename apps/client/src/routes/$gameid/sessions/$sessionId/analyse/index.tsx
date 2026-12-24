import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/$gameid/sessions/$sessionId/analyse/")({
  beforeLoad: ({ params, search }) => {
    throw redirect({ to: search.laps == null ? "/$gameid/sessions/$sessionId/analyse/debrief" : "/$gameid/sessions/$sessionId/analyse/track", params, search: true, hash: true, replace: true });
  },
  component: () => null,
});
