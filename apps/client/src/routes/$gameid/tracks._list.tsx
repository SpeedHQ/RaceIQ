import { createFileRoute, Outlet, useMatchRoute } from "@tanstack/react-router";
import { TrackViewer } from "@raceiq/tracks-catalogue/ui";

/** Tracks page layout: the free-roam cards and tabs stay mounted while the tab routes swap the content below. */
function TracksListLayout() {
  const matchRoute = useMatchRoute();
  const tab = matchRoute({ to: "/$gameid/tracks/time-attack" }) ? "time-attack" : matchRoute({ to: "/$gameid/tracks/sprint-race" }) ? "sprint-race" : "circuits";
  return (
    <TrackViewer tab={tab}>
      <Outlet />
    </TrackViewer>
  );
}

export const Route = createFileRoute("/$gameid/tracks/_list")({
  component: TracksListLayout,
});
