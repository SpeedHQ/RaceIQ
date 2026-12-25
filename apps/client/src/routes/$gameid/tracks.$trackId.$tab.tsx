import { createFileRoute } from "@tanstack/react-router";
import { SetupSettingsPanel } from "@raceiq/setups/ui";
import { TrackDetailRoute } from "@raceiq/tracks-catalogue/ui"

function TrackTabRoute() {
  const { tab } = Route.useParams();
  return <TrackDetailRoute tab={tab} SetupSettingsPanel={SetupSettingsPanel} />;
}

export const Route = createFileRoute("/$gameid/tracks/$trackId/$tab")({
  component: TrackTabRoute,
});
