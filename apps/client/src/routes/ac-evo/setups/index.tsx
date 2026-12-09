import { createFileRoute } from "@tanstack/react-router";
import { SetupTuneBrowser, useAcEvoCars } from "@raceiq/setups/ui";

function AcEvoTunesPage() {
  const { data: cars = [] } = useAcEvoCars();
  return (
    <div className="flex-1 overflow-auto">
      <SetupTuneBrowser gameId="ac-evo" routePrefix="/ac-evo" cars={cars} />
    </div>
  );
}

export const Route = createFileRoute("/ac-evo/setups/")({
  component: AcEvoTunesPage,
});
