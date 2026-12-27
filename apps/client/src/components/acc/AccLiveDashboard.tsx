import type { GameId } from "@raceiq/shared/games/ids";
import { useCarName } from "@raceiq/client-platform/hooks/catalog-queries";
import { useTrackName } from "@raceiq/client-platform/hooks/track-queries";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { LapTimeChart } from "@raceiq/client-ui/lap-time-chart";
import { NoDataView } from "../NoDataView";
import { RaceInfo } from "@raceiq/overlays/race-info";
import { RecordedLaps } from "../RecordedLaps";
import { PitEstimate } from "@raceiq/race-strategy/ui";
import { carDamageFromView } from "@raceiq/frontend-pure/car-damage";
import { m } from "@raceiq/client-platform/messages";
import { CarDamageSection } from "../telemetry/CarDamageSection";
// ── Main Dashboard ────────────────────────────────────────────────────────────

export function AccLiveDashboard({ gameId = "acc" }: { gameId?: GameId }) {
  const view = useTelemetryStore((s) => s.telemetryView);
  const sessionLaps = useTelemetryStore((s) => s.sessionLaps);
  const sectors = useTelemetryStore((s) => s.sectors);
  const pit = useTelemetryStore((s) => s.pit);
  const { data: circuitName } = useTrackName(view?.identity.trackId);
  const runRoute = useTelemetryStore((s) => s.telemetryFrame?.context.runRoute);
  const trackName = runRoute ? `${runRoute.mapName} · ${runRoute.routeName}` : circuitName;
  const { data: carName } = useCarName(view?.identity.carId);

  const damage = view ? carDamageFromView(view) : undefined;

  if (!view || view.simulator !== gameId) {
    return (
      <div className="flex-1 flex flex-col">
        <NoDataView />
      </div>
    );
  }

  return (
    <div data-live-dashboard-layout className="grid h-auto flex-1 grid-cols-1 gap-0 @5xl/workspace:h-full @5xl/workspace:grid-cols-2">
      {/* Left column: Pit Window */}
      <div className="border-r border-app-border overflow-auto">
        {/* Pit Window */}
        <div className="border-b border-app-border">
          <div>
            <PitEstimate view={view} pit={pit} />
          </div>
        </div>
        {damage && <CarDamageSection damage={damage} labels={{ title: m.f1live_section_damage(), allClear: m.f1live_damage_all_clear() }} />}
      </div>

      {/* Right column: Race (with sectors) + Charts + Recorded Laps */}
      <div data-live-dashboard-race className="overflow-auto flex flex-col">
        <RaceInfo view={view} sectors={sectors} trackName={trackName} carName={carName} sessionType={typeof view.session.type === "string" ? view.session.type : undefined} showTrackMap={false} showSectors={true} />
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
