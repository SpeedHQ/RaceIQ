import { useEffect } from "react";
import { useCarName } from "@raceiq/client-platform/hooks/catalog-queries";
import { useTrackName } from "@raceiq/client-platform/hooks/track-queries";
import { telemetryStore, useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { LapTimeChart } from "@raceiq/client-ui/lap-time-chart";
import { NoDataView } from "../NoDataView";
import { RaceInfo } from "@raceiq/overlays/race-info";
import { RecordedLaps } from "../RecordedLaps";
import { PitEstimate } from "@raceiq/race-strategy/ui";
import { LmuLiveOpponents, LmuPlayerData } from "./LmuPlayerData";


export function LMULiveDashboard() {
  useEffect(() => telemetryStore.actions.acquireLmuLiveContext(), []);
  const view = useTelemetryStore((state) => state.telemetryView);
  const lmuLiveContext = useTelemetryStore((state) => state.lmuLiveContext);
  const sessionLaps = useTelemetryStore((state) => state.sessionLaps);
  const sectors = useTelemetryStore((state) => state.sectors);
  const pit = useTelemetryStore((state) => state.pit);
  const { data: trackName } = useTrackName(view?.identity.trackId);
  const { data: carName } = useCarName(view?.identity.carId);

  if (!view || view.simulator !== "lmu" || view.lmu?.status === "unavailable") {
    return (
      <div className="flex-1 flex flex-col">
        <NoDataView />
        <LmuLiveOpponents context={lmuLiveContext} />
      </div>
    );
  }

  return (
    <div data-live-dashboard-layout data-live-dashboard-game="lmu" className="grid h-auto flex-1 grid-cols-1 gap-0 @5xl/workspace:h-full @5xl/workspace:grid-cols-2">
      <div className="border-r border-app-border overflow-auto">
        <div className="border-b border-app-border">
          <div>
            <PitEstimate view={view} pit={pit} />
          </div>
        </div>
        <LmuPlayerData
          values={view.valuesBySemanticId}
          units={view.unitsBySemanticId}
          states={Object.fromEntries(Object.entries(view.statusBySemanticId).map(([id, status]) => [id, status.resolution]))}
          freshness={Object.fromEntries(Object.entries(view.statusBySemanticId).map(([id, status]) => [id, status.freshness]))}
          context={view.lmu}
          referenceTime={{ domain: "wall-clock", milliseconds: view.receivedAtMs }}
        />
      </div>

      <div data-live-dashboard-race className="overflow-auto flex flex-col">
        <RaceInfo
          view={view}
          sectors={sectors}
          trackName={trackName}
          carName={carName}
          showTrackMap={false}
          showSectors={true}
        />
        <div className="shrink-0 h-[240px]">
          <LapTimeChart sessionLaps={sessionLaps} />
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto">
          <RecordedLaps laps={sessionLaps} />
        </div>
      </div>
    </div>
  );
}
