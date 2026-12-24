import { createFileRoute } from "@tanstack/react-router";
import { Fm23TuneBrowser } from "@raceiq/setups/ui";

export const Route = createFileRoute("/fm23/setups/")({
  component: () => (
    <div className="flex-1 overflow-auto">
      <Fm23TuneBrowser />
    </div>
  ),
});
