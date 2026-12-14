import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/overlays/")({
  beforeLoad: () => {
    throw redirect({ to: "/overlays/dashboards", replace: true });
  },
});
