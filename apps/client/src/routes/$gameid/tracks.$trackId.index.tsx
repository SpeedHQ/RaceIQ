import { createFileRoute } from "@tanstack/react-router";
import { SetupSettingsPanel } from "@raceiq/setups/ui";
import { TrackDetailRoute } from "@raceiq/tracks-catalogue/ui"

export const Route = createFileRoute("/$gameid/tracks/$trackId/")({
  component: () => <TrackDetailRoute tab="info" SetupSettingsPanel={SetupSettingsPanel} />,
});
