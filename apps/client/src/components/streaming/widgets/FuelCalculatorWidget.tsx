import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Minus, Plus } from "lucide-react";
import { cn } from "@raceiq/frontend-pure/class-names";
import { computeFuelCalc, type FuelCalcInput, type FuelCalculatorBaseline } from "@raceiq/shared/racing/fuel-calculator";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { client } from "@/lib/rpc";
import { rpcJson } from "@/lib/rpc-json";
import { useOverlaySample } from "@/lib/overlay-widgets/sample";
import type { OverlayConfig } from "@/lib/streaming-config";
import type { OverlayData } from "@/lib/streaming-data";
import { useTelemetryStore } from "@/stores/telemetry";
import { m } from "@/paraglide/messages";
import { DASH, OverlayLabel, OverlayNotice, OverlayPanel, OverlayStat } from "../overlay-ui";
import { fuelAmountForDisplay } from "./widget-format";

type Mode = FuelCalcInput["mode"];
interface Stored { mode: Mode; raceLaps?: number; raceMinutes?: number; marginLaps: number }

const DEFAULT_STORED: Stored = { mode: "laps", marginLaps: 1 };
const FALLBACK_RACE_LAPS = 10;
const HOUR_MINUTES = 60;
const MARGIN_STEP = 0.5;

function readStored(key: string): Stored {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return DEFAULT_STORED;
    const parsed = JSON.parse(raw) as Partial<Stored>;
    const positive = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : undefined;
    return {
      mode: parsed.mode === "time" ? "time" : "laps",
      raceLaps: positive(parsed.raceLaps),
      raceMinutes: positive(parsed.raceMinutes),
      marginLaps: typeof parsed.marginLaps === "number" && parsed.marginLaps >= 0 ? parsed.marginLaps : DEFAULT_STORED.marginLaps,
    };
  } catch {
    return DEFAULT_STORED;
  }
}

function useStoredState(key: string): [Stored, (patch: Partial<Stored>) => void] {
  const [state, setState] = useState<{ key: string; value: Stored }>(() => ({ key, value: readStored(key) }));
  const value = state.key === key ? state.value : readStored(key);
  useEffect(() => {
    if (state.key !== key) setState({ key, value });
  }, [state.key, key, value]);
  function update(patch: Partial<Stored>) {
    const next = { ...value, ...patch };
    setState({ key, value: next });
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      return;
    }
  }
  return [value, update];
}

function useFuelBaseline(gameId: string | undefined, carId: string | undefined, trackId: string | undefined, enabled: boolean) {
  return useQuery<FuelCalculatorBaseline>({
    queryKey: ["fuel-calculator", gameId, carId, trackId],
    queryFn: async () => rpcJson<FuelCalculatorBaseline>(await client.api["fuel-calculator"].$get({}, { headers: { "X-Game-Id": gameId! } })),
    enabled: enabled && !!gameId,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
}

function WholeNumberInput({ label, value, onCommit }: { label: string; value: number; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const parsed = Math.round(Number(draft));
    if (Number.isFinite(parsed) && parsed >= 1) onCommit(parsed);
    else setDraft(String(value));
  };
  return (
    <Input
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      aria-label={label}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => { if (event.key === "Enter") commit(); }}
      className="h-8 w-20 text-center font-mono font-semibold tabular-nums"
    />
  );
}

function RaceTimeStepper({ minutes, onChange }: { minutes: number; onChange: (minutes: number) => void }) {
  const label = m.overlays_fuelcalc_race_minutes();
  const step = (delta: number, text: string) => (
    <Button type="button" variant="default" size="sm" className="px-2 font-mono tabular-nums" disabled={minutes + delta < 1} onClick={() => onChange(minutes + delta)}>{text}</Button>
  );
  return (
    <div className="flex items-center justify-between gap-2">
      <OverlayLabel>{label}</OverlayLabel>
      <div className="flex items-center gap-1.5">
        {step(-HOUR_MINUTES, m.overlays_fuelcalc_minus_hour())}
        {step(-1, m.overlays_fuelcalc_minus_minute())}
        <span className="flex items-center"><WholeNumberInput label={label} value={minutes} onCommit={onChange} /><span className="ml-1 font-sans text-app-label font-medium text-app-text-muted">{m.overlays_fuelcalc_minutes_unit()}</span></span>
        {step(1, m.overlays_fuelcalc_plus_minute())}
        {step(HOUR_MINUTES, m.overlays_fuelcalc_plus_hour())}
      </div>
    </div>
  );
}

function Stepper({ label, value, unit, onStep, canDecrease, onInput }: { label: string; value: string; unit?: string; onStep: (direction: -1 | 1) => void; canDecrease: boolean; onInput?: (value: number) => void }) {
  const unitLabel = unit && <span className="ml-1 font-sans text-app-label font-medium text-app-text-muted">{unit}</span>;
  return (
    <div className="flex items-center justify-between gap-2">
      <OverlayLabel>{label}</OverlayLabel>
      <div className="flex items-center gap-1.5">
        <Button type="button" variant="default" size="icon-sm" aria-label={m.overlays_fuelcalc_decrease({ field: label })} disabled={!canDecrease} onClick={() => onStep(-1)}><Minus /></Button>
        {onInput
          ? <span className="flex items-center"><WholeNumberInput label={label} value={Number(value)} onCommit={onInput} />{unitLabel}</span>
          : <span className="min-w-14 text-center font-mono text-app-heading font-semibold tabular-nums">{value}{unitLabel}</span>}
        <Button type="button" variant="default" size="icon-sm" aria-label={m.overlays_fuelcalc_increase({ field: label })} onClick={() => onStep(1)}><Plus /></Button>
      </div>
    </div>
  );
}

function ModeToggle({ mode, onChange }: { mode: Mode; onChange: (mode: Mode) => void }) {
  const option = (value: Mode, label: string) => (
    <Button key={value} type="button" size="sm" variant={mode === value ? "selected-toggle" : "default"} aria-pressed={mode === value} onClick={() => onChange(value)}>{label}</Button>
  );
  return (
    <div role="group" aria-label={m.overlays_fuelcalc_mode()} className="flex gap-1.5">
      {option("laps", m.overlays_fuelcalc_mode_laps())}
      {option("time", m.overlays_fuelcalc_mode_time())}
    </div>
  );
}

export function FuelCalculatorPanel({ data, unit }: { data: OverlayData; unit: OverlayConfig["unit"] }) {
  const sample = useOverlaySample();
  const storeView = useTelemetryStore((state) => state.telemetryView);
  const view = sample?.view ?? storeView;
  const gameId = view?.simulator;
  const carId = view?.identity.carId ?? "unknown";
  const trackId = view?.identity.trackId ?? "unknown";
  const [stored, update] = useStoredState(`raceiq:fuelcalc:${gameId ?? "unknown"}:${carId}:${trackId}`);
  const baselineQuery = useFuelBaseline(gameId, carId, trackId, !sample && data.fuelDataStatus === "available");
  const baseline = baselineQuery.data?.live ? baselineQuery.data : undefined;
  const recorded = baseline?.recorded ?? null;
  const live = data.fuel;

  const nativeUnit = recorded ? baseline?.unit ?? null : live?.unit ?? null;
  const fuelPerLap = recorded?.fuelPerLap ?? live?.perLap;
  const liveMatchesUnit = live !== undefined && live.unit === nativeUnit;
  const raceLaps = stored.raceLaps ?? data.totalLaps ?? FALLBACK_RACE_LAPS;
  const timeLeftS = view?.timing.timeLeftS;
  const raceMinutes = stored.raceMinutes ?? (timeLeftS !== undefined && timeLeftS > 0 ? Math.max(1, Math.round(timeLeftS / 60)) : 30);

  const result = useMemo(() => {
    if (fuelPerLap === undefined || fuelPerLap <= 0) return null;
    return computeFuelCalc({
      mode: stored.mode,
      raceLaps,
      raceMinutes,
      marginLaps: stored.marginLaps,
      fuelPerLap,
      avgLapTimeMs: recorded?.avgLapTimeMs,
      currentFuel: liveMatchesUnit ? live?.amount : undefined,
      capacity: nativeUnit === "%" ? 100 : liveMatchesUnit ? live?.capacityL : undefined,
    });
  }, [stored.mode, stored.marginLaps, raceLaps, raceMinutes, fuelPerLap, recorded?.avgLapTimeMs, liveMatchesUnit, live, nativeUnit]);

  if (data.fuelDataStatus === "unsupported") return <OverlayPanel title={m.overlays_streaming_widget_fuelcalc_title()}><OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice></OverlayPanel>;
  if (!live && !recorded) return <OverlayPanel title={m.overlays_streaming_widget_fuelcalc_title()}><OverlayNotice>{m.streaming_fuel_waiting()}</OverlayNotice></OverlayPanel>;

  const display = (amount: number | undefined) => {
    if (amount === undefined || nativeUnit === null) return { text: DASH, unit: undefined };
    const converted = fuelAmountForDisplay(amount, nativeUnit, unit);
    return { text: converted.amount.toFixed(1), unit: converted.unit };
  };
  const needed = display(result?.fuelNeeded);
  const toAdd = display(result?.fuelToAdd);
  const source = recorded ? m.overlays_fuelcalc_source_recorded({ laps: recorded.sampleLaps }) : m.overlays_fuelcalc_source_live();
  const timeNeedsLapTime = stored.mode === "time" && recorded === null;

  return (
    <OverlayPanel
      title={m.overlays_streaming_widget_fuelcalc_title()}
      meta={source}
      bodyClassName="flex flex-col gap-2.5 p-3"
    >
      <ModeToggle mode={stored.mode} onChange={(mode) => update({ mode })} />
      {stored.mode === "laps"
        ? <Stepper label={m.overlays_fuelcalc_race_laps()} value={String(raceLaps)} unit={m.streaming_laps_unit()} canDecrease={raceLaps > 1} onStep={(direction) => update({ raceLaps: Math.max(1, raceLaps + direction) })} onInput={(value) => update({ raceLaps: value })} />
        : <RaceTimeStepper minutes={raceMinutes} onChange={(value) => update({ raceMinutes: value })} />}
      <Stepper label={m.overlays_fuelcalc_margin()} value={stored.marginLaps.toFixed(1)} unit={m.streaming_laps_unit()} canDecrease={stored.marginLaps > 0} onStep={(direction) => update({ marginLaps: Math.max(0, stored.marginLaps + direction * MARGIN_STEP) })} />
      {timeNeedsLapTime
        ? <p role="status" className="text-app-detail text-app-text-muted">{m.overlays_fuelcalc_time_needs_lap_time()}</p>
        : (
          <div className={cn("grid grid-cols-4 gap-3 border-t border-app-border pt-2.5")}>
            <OverlayStat label={m.overlays_fuelcalc_laps_to_cover()} value={result ? result.lapsToCover : DASH} valueClassName="text-app-heading" />
            <OverlayStat label={m.overlays_fuelcalc_fuel_needed()} value={needed.text} unit={needed.unit} valueClassName="text-app-heading" />
            <OverlayStat label={m.overlays_fuelcalc_fuel_to_add()} value={toAdd.text} unit={toAdd.unit} valueClassName="text-app-heading" />
            <OverlayStat label={m.overlays_fuelcalc_stops()} value={result?.stopsNeeded ?? DASH} valueClassName="text-app-heading" />
          </div>
        )}
    </OverlayPanel>
  );
}
