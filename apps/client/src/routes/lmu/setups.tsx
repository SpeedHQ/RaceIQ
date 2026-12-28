import { createFileRoute, Outlet } from "@tanstack/react-router";

export const Route = createFileRoute("/lmu/setups")({
  component: () => <Outlet />,
});
