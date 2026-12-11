import { createFileRoute } from "@tanstack/react-router";
import { ImportSetupFile, useAccCars } from "@raceiq/setups/ui";

function ImportAccSetupPage() {
  const { data: cars = [] } = useAccCars();
  return (
    <div className="flex-1 overflow-auto">
      <ImportSetupFile gameId="acc" routePrefix="/acc" gameLabel="ACC" cars={cars} />
    </div>
  );
}

export const Route = createFileRoute("/acc/setups/import")({
  component: ImportAccSetupPage,
});
