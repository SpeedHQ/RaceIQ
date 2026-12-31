import type { LivePitData, LiveSectorData } from "@raceiq/shared/racing/live/types";
import { primaryTireTemperatureC, primaryTireTemperaturesC, type LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { formatGear } from "@raceiq/frontend-pure/gear";
import { SectorTimes } from "@raceiq/client-ui/sector-times";
import { TireGrid } from "../telemetry/TireGrid";
import { LastPitTiresPanel } from "../iracing/LastPitTiresPanel";
import { DashShell } from "./dash-shell";
import { FitToViewport } from "@raceiq/client-ui/FitToViewport";
import { RevBar } from "./RevBar";
import { getLocale } from "@raceiq/client-platform/runtime";
import { m } from "@raceiq/client-platform/messages";
import { formatClock } from "@raceiq/overlays/timing-common";
type Tires = LiveTelemetryView["tires"];
type WheelKey = "fl" | "fr" | "rl" | "rr";

interface ComboDashProps {
  view?: LiveTelemetryView | null;
  sectors: LiveSectorData | null;
  pit: LivePitData | null;
  unitSystem: "metric" | "imperial";
  tireHealthThresholds?: { green: number; yellow: number };
}

export function ComboDash({ view, sectors, pit, unitSystem, tireHealthThresholds }: ComboDashProps) {
  return (
    <DashShell>
      <div className="h-full w-full grid grid-cols-[3fr_1fr] grid-rows-[1fr_2fr_5fr] gap-3 p-4">
        <EngineSpeed engine={view?.engine} />

        <div className="row-span-2 min-h-0">
          <RemainingTile pit={pit} />
        </div>

        <div className="grid grid-cols-3 gap-3 min-h-0">
          <div className="min-w-0 min-h-0">
            <Tile label="GEAR">
              <div className="text-app-instrument-primary font-black leading-none">{formatGear(view?.inputs.gear) ?? "N"}</div>
            </Tile>
          </div>
          <div className="min-w-0 min-h-0">
            <SpeedTile speedMps={view?.motion.speedMps ?? 0} unitSystem={unitSystem} />
          </div>
          <div className="min-w-0 min-h-0">
            <LapTile timing={view?.timing} />
          </div>
        </div>

        <div className="col-span-2 min-h-0 flex gap-3">
          <div className="flex-[3] min-w-0 min-h-0 rounded-md border border-app-text/10 bg-app-text/[0.02] overflow-hidden">
            {view ? (
              <FitToViewport padding={12} alignX="start" alignY="center">
                <div style={{ width: 560 }} className="space-y-3">
                  <SectorTimes sectors={sectors} />
                </div>
              </FitToViewport>
            ) : (
              <WaitingMessage>{m.dash_waiting_lap_data()}</WaitingMessage>
            )}
          </div>
          <div className="flex-[2] min-w-0 min-h-0 rounded-md border border-app-text/10 bg-app-text/[0.02] overflow-hidden">
            <TirePanel tires={view?.tires} lastPitTires={view?.lastPitTires} healthThresholds={tireHealthThresholds} />
          </div>
        </div>
      </div>
    </DashShell>
  );
}

function EngineSpeed({ engine }: { engine: LiveTelemetryView["engine"] | undefined }) {
  const rpm = engine?.rpm ?? 0;
  return (
    <div className="relative flex items-center gap-3 min-h-0">
      <div className="flex-1 h-full">
        <RevBar rpm={rpm} idle={engine?.idleRpm ?? 0} max={engine?.maxRpm ?? 10000} segments={80} />
      </div>
      <div className="text-app-text/90 font-mono text-sm tabular-nums whitespace-nowrap">{Math.round(rpm).toLocaleString(getLocale())} RPM</div>
    </div>
  );
}

function RemainingTile({ pit }: { pit: LivePitData | null }) {
  const weakestTire = findWeakestTire(pit?.tireEstimates?.toCliff ?? []);
  return (
    <Tile label="REMAINING">
      <div className="space-y-2">
        <LapsRemainingRow label="FUEL" laps={pit?.fuelLapsRemaining ?? null} />
        <LapsRemainingRow label={weakestTire ? `TYRE (${weakestTire.label})` : "TYRE"} laps={weakestTire?.laps ?? null} />
      </div>
    </Tile>
  );
}

function findWeakestTire(lapsToCliff: readonly (number | null)[]): { label: string; laps: number } | null {
  let weakest: { label: string; laps: number } | null = null;
  for (const [index, label] of ["FL", "FR", "RL", "RR"].entries()) {
    const laps = lapsToCliff[index];
    if (laps == null) continue;
    if (weakest == null || laps < weakest.laps) weakest = { label, laps };
  }
  return weakest;
}

function lapsRemainingColor(laps: number | null): string {
  if (laps == null) return "text-app-text/40";
  if (laps < 3) return "text-(--severity-critical)";
  return laps < 8 ? "text-(--severity-caution)" : "text-(--severity-nominal)";
}

function SpeedTile({ speedMps, unitSystem }: { speedMps: number; unitSystem: ComboDashProps["unitSystem"] }) {
  const { label, perMps } = unitSystem === "metric" ? { label: "KM/H", perMps: 3.6 } : { label: "MPH", perMps: 2.23694 };
  return (
    <Tile label={label}>
      <div className="text-app-instrument-secondary font-black leading-none">{Math.round(speedMps * perMps)}</div>
    </Tile>
  );
}

function LapTile({ timing }: { timing: LiveTelemetryView["timing"] | undefined }) {
  const lapNumber = timing?.lapNumber ?? 0;
  const totalLaps = timing?.totalLaps;
  const timeLeftS = timing?.timeLeftS;
  return (
    <Tile label="LAP">
      <div className="text-app-instrument-secondary font-black leading-none tabular-nums">
        {lapNumber > 0 ? lapNumber : "-"}
        {totalLaps && totalLaps > 0 ? <span className="text-app-text/40">/{totalLaps}</span> : null}
      </div>
      {timeLeftS !== undefined && <div data-testid="time-left" className="mt-1 text-sm font-mono font-bold tabular-nums text-app-text/60">{formatClock(timeLeftS)}</div>}
    </Tile>
  );
}

function TirePanel({ tires, lastPitTires, healthThresholds = { green: 0.7, yellow: 0.4 } }: { tires: Tires | undefined; lastPitTires: LiveTelemetryView["lastPitTires"]; healthThresholds: ComboDashProps["tireHealthThresholds"] }) {
  if (lastPitTires) {
    return (
      <FitToViewport padding={4} maxScale={5}>
        <div style={{ width: 400 }}><LastPitTiresPanel tires={lastPitTires} /></div>
      </FitToViewport>
    );
  }
  if (!tires) return <WaitingMessage>{m.dash_waiting_tire_data()}</WaitingMessage>;
  return (
    <FitToViewport padding={4} maxScale={5}>
      <div style={{ width: 400 }} className="[&>div>:first-child]:hidden">
        <TireGrid
          fl={tireReadings(tires, "fl")}
          fr={tireReadings(tires, "fr")}
          rl={tireReadings(tires, "rl")}
          rr={tireReadings(tires, "rr")}
          healthThresholds={healthThresholds}
          tempThresholds={{ blue: 60, orange: 85, red: 100 }}
          temperatureAvailable={primaryTireTemperaturesC(tires) !== undefined}
          healthAvailable={tires.wear !== undefined}
        />
      </div>
    </FitToViewport>
  );
}

function tireReadings(tires: Tires, wheel: WheelKey) {
  return {
    tempC: Math.round(primaryTireTemperatureC(tires, wheel) ?? 0),
    wear: tires.wear?.[wheel] ?? 0,
    ...(tires.brakeTemperatureC ? { brakeTemp: tires.brakeTemperatureC[wheel] } : {}),
    ...(tires.pressurePsi ? { pressure: tires.pressurePsi[wheel] } : {}),
  };
}

function WaitingMessage({ children }: { children: string }) {
  return <div className="h-full flex items-center justify-center text-app-text/40 text-sm tracking-widest uppercase">{children}</div>;
}

function LapsRemainingRow({ label, laps }: { label: string; laps: number | null }) {
  return (
    <div>
      <div className="text-app-text/40 text-xs tracking-widest uppercase">{label}</div>
      <div className={`text-app-instrument-value font-black leading-none tabular-nums ${lapsRemainingColor(laps)}`}>
        {laps != null ? laps.toFixed(1) : "—"}
        <span className="text-app-text/40 text-base font-semibold ml-2">{m.streaming_laps_unit()}</span>
      </div>
    </div>
  );
}

function Tile({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="relative rounded-md border border-app-text/10 bg-app-text/[0.02] flex flex-col overflow-hidden min-w-0 min-h-0 h-full">
      <div className="shrink-0 text-app-text/40 text-xs tracking-widest uppercase px-3 pt-2">{label}</div>
      <div className="flex-1 min-h-0">
        <FitToViewport padding={6}>{children}</FitToViewport>
      </div>
    </div>
  );
}
