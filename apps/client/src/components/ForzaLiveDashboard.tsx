import { useCarName } from "@raceiq/client-platform/hooks/catalog-queries";
import { useTrackName } from "@raceiq/client-platform/hooks/track-queries";
import { useDemoMode } from "../hooks/useDemoMode";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { PitEstimate } from "@raceiq/race-strategy/ui";
import { LiveRacePanel } from "./LiveRacePanel";
import { NoDataView } from "./NoDataView";
import { Button } from "@raceiq/client-ui/button";

function DemoControls({ demo }: { demo: ReturnType<typeof useDemoMode> }) {
  if (!import.meta.env.DEV) return null;
  return (
    <div className="flex items-center justify-end border-b border-app-border p-2">
        <Button
          variant="app-ghost"
          size="app-sm"
          onClick={demo.toggle}
          disabled={demo.loading}
          className={`!border font-mono font-semibold ${
            demo.active
              ? "bg-status-warning/20 border-status-warning/50 text-status-warning hover:bg-status-warning/30"
              : demo.loading
                ? "border-app-border text-app-text-dim cursor-wait"
                : "border-app-border text-app-text-muted hover:text-app-text hover:border-app-border-hover"
          }`}
        >
          {demo.loading ? "Loading..." : demo.active ? "Stop Demo" : "Demo"}
        </Button>
    </div>
  );
}

export function ForzaLiveDashboard() {
  const view = useTelemetryStore((s) => s.telemetryView);
  const serverStatus = useTelemetryStore((s) => s.serverStatus);
  const sessionLaps = useTelemetryStore((s) => s.sessionLaps);
  const sectors = useTelemetryStore((s) => s.sectors);
  const trackId = view?.identity.trackId ?? serverStatus?.currentSession?.trackId;
  const carId = view?.identity.carId;
  const { data: trackName } = useTrackName(trackId);
  const { data: carName } = useCarName(carId);
  const pit = useTelemetryStore((s) => s.pit);
  const demo = useDemoMode();

  if (!view) {
    return (
      <div className="flex-1 flex flex-col">
        <DemoControls demo={demo} />
        <NoDataView />
      </div>
    );
  }

  return (
    <div data-live-dashboard-layout className="grid h-auto flex-1 grid-cols-1 gap-0 @5xl/workspace:h-full @5xl/workspace:grid-cols-2">
      <div className="min-w-0 border-r border-app-border overflow-auto">
        <DemoControls demo={demo} />
        <PitEstimate view={view} pit={pit} />
      </div>

      <div data-live-dashboard-race className="min-w-0 overflow-y-auto overflow-x-hidden flex flex-col">
        <LiveRacePanel view={view} sectors={sectors} trackName={trackName} carName={carName} sessionLaps={sessionLaps} />
      </div>
    </div>
  );
}
