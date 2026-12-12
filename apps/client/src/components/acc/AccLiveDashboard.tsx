import { tryGetGame } from "@raceiq/shared/games/registry"
import { m } from "@/paraglide/messages";
import type { GameId } from "@raceiq/shared/games/ids";
import { useCarName, useTirePressureOptimal } from "../../hooks/catalog-queries";
import { useTrackName } from "../../hooks/track-queries";
import { useTelemetryStore } from "../../stores/telemetry";
import { primaryTireTemperatureC } from "../../lib/live-telemetry-view";
import { LapTimeChart } from "../LapTimeChart";
import { NoDataView } from "../NoDataView";
import { RaceInfo } from "../RaceInfo";
import { RecordedLaps } from "../RecordedLaps";
import { PitEstimate } from "../telemetry/PitEstimate";
import { TireGrid } from "../telemetry/TireGrid";
import { AccOpponentStandings } from "./AccOpponentStandings";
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
  const pressureOptimal = useTirePressureOptimal(gameId, view?.identity.carId);

  if (!view || view.simulator !== gameId) {
    return (
      <div className="flex-1 flex flex-col">
        <NoDataView />
      </div>
    );
  }

  const wheelData = (corner: "fl" | "fr" | "rl" | "rr") => {
    const surface = view.tires.surfaceTemperatureC?.[corner];
    return {
      tempC: primaryTireTemperatureC(view.tires, corner) ?? 0,
      ...(gameId === "ac-evo" && view.tires.coreTemperatureC ? { coreTempC: view.tires.coreTemperatureC[corner] } : {}),
      ...(gameId === "ac-evo" && surface?.inner !== undefined && surface.middle !== undefined && surface.outer !== undefined
        ? { temperatureBandsC: { inner: surface.inner, middle: surface.middle, outer: surface.outer } } : {}),
      wear: view.tires.wear?.[corner] ?? 0,
      ...(view.tires.brakeTemperatureC ? { brakeTemp: view.tires.brakeTemperatureC[corner] } : {}),
      ...(view.tires.brakePadRemainingMm ? { brakePadMm: view.tires.brakePadRemainingMm[corner] } : {}),
      ...(view.tires.pressurePsi ? { pressure: view.tires.pressurePsi[corner] } : {}),
    };
  };

  return (
    <div data-live-dashboard-layout className="grid h-auto flex-1 grid-cols-1 gap-0 @5xl/workspace:h-full @5xl/workspace:grid-cols-2">
      {/* Left column: Tires + Pit Window */}
      <div className="border-r border-app-border overflow-auto">
        {/* Tires */}
        <div className="p-3">
          <TireGrid
            fl={wheelData("fl")}
            fr={wheelData("fr")}
            rl={wheelData("rl")}
            rr={wheelData("rr")}
            healthThresholds={tryGetGame(gameId)?.tireHealthThresholds ?? { green: 0.85, yellow: 0.7 }}
            tempThresholds={{ blue: 70, orange: 100, red: 110 }}
            pressureOptimal={pressureOptimal}
            brakeTempThresholds={tryGetGame(gameId)?.brakeTempThresholds}
            compound={typeof view.tires.compound === "string" ? view.tires.compound : undefined}
            healthAvailable={view.tires.wear !== undefined}
          />
        </div>

        {/* Pit Window */}
        <div className="border-b border-app-border">
          <div className="p-2 border-b border-app-border">
            <h2 className="text-xs font-semibold text-app-text-muted uppercase tracking-wider">{m.label_pit_window()}</h2>
          </div>
          <div className="p-3">
            <PitEstimate view={view} pit={pit} />
          </div>
        </div>
      </div>

      {/* Right column: Race (with sectors) + Charts + Recorded Laps */}
      <div data-live-dashboard-race className="overflow-auto flex flex-col">
        <RaceInfo view={view} sectors={sectors} trackName={trackName} carName={carName} sessionType={typeof view.session.type === "string" ? view.session.type : undefined} showTrackMap={false} showSectors={true} />
        <AccOpponentStandings competitors={view.competitors} playerCarIndex={view.identity.playerCarIndex} opponentSource={view.opponentSource} />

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
