import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { LiveEngineerDevHostProvider } from "@/features/live-engineer-dev-host";

function DevLayout() {
  return (
    <div className="h-full overflow-hidden bg-app-surface">
      <LiveEngineerDevHostProvider>
        <Outlet />
      </LiveEngineerDevHostProvider>
    </div>
  );
}

export const Route = createFileRoute("/dev")({
  beforeLoad: ({ location }) => {
    if (location.pathname === "/dev") {
      throw redirect({ to: "/dev/state", replace: true });
    }
  },
  component: DevLayout,
});
