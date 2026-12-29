import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/$gameid/sessions/$sessionId/analyse/overview")({
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/$gameid/sessions/$sessionId/analyse/debrief", params, search: true, replace: true });
  },
  component: () => null,
});
