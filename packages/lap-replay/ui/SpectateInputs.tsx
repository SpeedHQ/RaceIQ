import { useMemo, useSyncExternalStore } from "react";
import { getTelemetryVariable } from "@raceiq/shared/telemetry/catalog/query";
import { controlInputPercent, balanceColor, resolveTireStatuses } from "@raceiq/scene-3d/vehicle-dynamics";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { SteeringWheel } from "@raceiq/client-ui/steering-wheel";
import type { SpectateController, ReplaySession, SpectateReading, SpectateSnapshot } from "@raceiq/lap-replay-contracts";
import { channelValue, type SpectateChannel } from "./spectate-channels";
import { getGame } from "@raceiq/shared/games/registry";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import type { AnalysisTelemetryMetric } from "@raceiq/shared/games/types";
import { resolveBalance } from "@raceiq/analysis-core/racing/analysis/metric-values";
import { AMS2_POLO_GEOMETRY_DISCLOSURE } from "./spectate-replay";
import { useEstimatedSlipAngles, type EstimatedSlipAngles } from "./use-estimated-slip-angles";
import { ERS_DEPLOY_MODES, readERSDeployMode } from "./spectate-ers-mode";
import { AMS2_BALANCE_METRIC } from "./spectate-analytics";

function number(reading: SpectateReading | null, key: string): number | null {
  const value = reading?.values[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function display(value: number | null, digits = 0) {
  return value === null ? "—" : value.toFixed(digits);
}
type Side = "a" | "b";
const lapColor = (side: Side) => `var(--comparison-lap-${side})`;
/** Lap A keeps the app accent until there is a lap B to tell it from. */
const lapAColor = (compare: boolean) => compare ? lapColor("a") : "var(--app-accent)";

/** Largest value either lap recorded on `key`, as a gauge's full scale; at least 1. */
function largestRecorded(pair: ReplaySession, key: string, convert: (value: number) => number): number {
  let maximum = 1;
  for (const lap of pair.b ? [pair.a, pair.b] : [pair.a])
    for (const sample of lap.samples) {
      const value = sample.values[key];
      if (typeof value === "number" && Number.isFinite(value)) maximum = Math.max(maximum, convert(value));
    }
  return maximum;
}

function Pedal({ label, keyName, a, b, single }: { label: string; keyName: "inputs.brake" | "inputs.accel"; a: SpectateReading | null; b: SpectateReading | null; single: boolean }) {
  const percent = (reading: SpectateReading | null) => {
    const value = number(reading, keyName);
    return value === null ? null : controlInputPercent(value);
  };
  const sides = single
    ? [{ side: "A", value: percent(a), color: keyName === "inputs.brake" ? "var(--ch-brake)" : "var(--ch-throttle)" }]
    : [{ side: "A", value: percent(a), color: lapColor("a") }, { side: "B", value: percent(b), color: lapColor("b") }];
  return (
    <div className="flex min-w-9 flex-col self-stretch text-center text-app-caption text-app-text-secondary @xl/scene:min-w-[54px]">
      <div className="order-last mt-0.5 text-app-caption sm:mt-1 sm:text-app-label">{label}</div>
      <div className="flex flex-1 justify-center gap-1.5">
        {sides.map(({ side, value, color }) => (
          <div key={side} data-pedal={keyName} className="flex flex-col items-center gap-0.5" aria-label={single ? `${label}: ${display(value)}%` : m.spectate_pedal_readout({ side, label, value: display(value) })}>
            {!single && <span>{side}</span>}
            <div className="flex min-h-7 w-2 flex-1 items-end overflow-hidden rounded-sm bg-app-progress-track">
              <i className="block w-full" style={{ height: `${value ?? 0}%`, background: color }} />
            </div>
            <span className="w-9 shrink-0 whitespace-nowrap tabular-nums">
              {display(value)}
              {value === null ? "" : "%"}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
function BatteryModeRail({ a, b, single }: { a: SpectateReading | null; b: SpectateReading | null; single?: boolean }) { const modeA = readERSDeployMode(a);
const modeB = readERSDeployMode(b);
return (
  <div role="group" aria-label={m.f1live_ers_label()} className="flex min-w-0 items-center justify-center gap-3 whitespace-nowrap text-app-caption" data-battery-mode-a={modeA ?? "unavailable"} data-battery-mode-b={single ? undefined : modeB ?? "unavailable"}>
    <span className="text-app-text-secondary">{m.f1live_ers_label()}</span>
    {[{ side: "A", mode: modeA, color: "var(--comparison-lap-a)" }, ...(!single ? [{ side: "B", mode: modeB, color: "var(--comparison-lap-b)" }] : [])].map(({ side, mode, color }) => (
      <span key={side} className="inline-flex items-center gap-1">
        {!single && <strong style={{ color }}>{side}</strong>}
        <span style={{ color: mode === null ? "var(--app-text-secondary)" : ERS_DEPLOY_MODES[mode].color }}>{mode === null ? m.analyse_unavailable() : m[ERS_DEPLOY_MODES[mode].label]()}</span>
      </span>
    ))}
  </div>
); }

/** Per-wheel slip angles for replays that estimate them; the recorded channel wins where it has a value. */
function mergedSlipAngles(reading: SpectateReading | null, estimated: EstimatedSlipAngles | undefined): EstimatedSlipAngles | undefined {
  if (!reading || !estimated) return undefined;
  const recorded = reading.values["tires.tire-slip-angle"];
  const at = (index: number) => Array.isArray(recorded) && typeof recorded[index] === "number" && Number.isFinite(recorded[index]) ? recorded[index] : estimated[index]!;
  return [at(0), at(1), at(2), at(3)];
}

function TractionRail({ reading, analysis, slipAngles, side, compare }: { reading: SpectateReading | null; analysis: Pick<ReturnType<typeof resolveAnalysisTelemetry>, "traction" | "slipAngle">; slipAngles: EstimatedSlipAngles | undefined; side: "a" | "b"; compare: boolean }) {
  const statuses = reading ? resolveTireStatuses(reading, analysis, slipAngles) : [];
  return <div className="flex items-center gap-1.5">
    {compare && <strong style={{ color: `var(--comparison-lap-${side})` }}>{side.toUpperCase()}</strong>}
    <div className="grid grid-cols-2 gap-x-2 gap-y-0.5">
      {["FL", "FR", "RL", "RR"].map((wheel, index) => {
        const status = statuses[index] ?? null;
        return <output key={wheel} aria-label={`${compare ? `${side.toUpperCase()} ` : ""}${m.analyse_dynamics_traction()} ${wheel}`} aria-live="off" data-traction-side={side} data-traction-wheel={wheel} data-traction-state={status?.label ?? "unavailable"} className="whitespace-nowrap font-mono tabular-nums" style={{ color: status?.color ?? "var(--app-text-secondary)" }}>
          <span className="text-app-text-secondary">{wheel} </span>{status?.label ?? "—"}
        </output>;
      })}
    </div>
  </div>;
}

interface LapTires {
  side: Side;
  /** The recorded reading, with estimated slip angles filled in where the game publishes none. */
  reading: SpectateReading | null;
  slipAngles: EstimatedSlipAngles | undefined;
  estimatedGeometry: boolean;
}
/** Without a lap B, side B estimates nothing. */
function useLapTires(pair: ReplaySession, side: Side, reading: SpectateReading | null): LapTires {
  const { lapA, lapB } = pair.comparison;
  const { carId } = (side === "b" && lapB) || lapA;
  const { slipAngles: estimated, geometry } = useEstimatedSlipAngles(pair, pair[side] ?? pair.a, carId, pair[side] ? reading?.time : undefined);
  const slipAngles = mergedSlipAngles(reading, estimated);
  return {
    side, slipAngles, estimatedGeometry: !!geometry?.estimated,
    reading: reading && slipAngles ? { ...reading, values: { ...reading.values, "tires.tire-slip-angle": slipAngles } } : reading,
  };
}

/** AMS2 balance also uses the slip angles when all four wheels have one. */
function balanceMetric(gameId: ReplaySession["gameId"], recorded: AnalysisTelemetryMetric, reading: SpectateReading): AnalysisTelemetryMetric {
  if (gameId !== "ams2") return recorded;
  const angles = reading.values["tires.tire-slip-angle"];
  return Array.isArray(angles) && angles.length >= 4 && angles.slice(0, 4).every(value => typeof value === "number" && Number.isFinite(value))
    ? { ...AMS2_BALANCE_METRIC, binding: { kind: "derived", derivation: "physical-balance-v1", requires: [...AMS2_BALANCE_METRIC.binding!.requires, "tires.tire-slip-angle"] } }
    : AMS2_BALANCE_METRIC;
}

const balanceLabels = {
  neutral: () => m.dynamics_state_neutral(),
  understeer: () => m.dynamics_state_understeer(),
  oversteer: () => m.dynamics_state_oversteer(),
} as const;

function BalanceReadout({ side, balance, compare }: { side: Side; balance: ReturnType<typeof resolveBalance>; compare: boolean }) {
  return (
    <div className="flex items-center gap-1">
      {compare && <strong style={{ color: lapColor(side) }}>{side.toUpperCase()}</strong>}
      <output aria-label={compare ? `${side.toUpperCase()} ${m.spectate_balance()}` : m.spectate_balance()} aria-live="off" data-balance-side={side} data-balance-state={balance?.state ?? "unavailable"} data-balance-value={balance?.balance ?? ""} className="inline-block whitespace-nowrap tabular-nums" style={{ color: balance ? balanceColor(balance.state) : "var(--app-text-secondary)" }}>
        {balance ? balanceLabels[balance.state]() : "—"}
      </output>
    </div>
  );
}

/** The driver aids each lap reported at least once. */
function recordedAids(pair: ReplaySession) {
  const channels = [
    { label: "TC", id: "electronics.tc-active" },
    { label: "ABS", id: pair.gameId === "iracing" ? "brakes.brake-ab-sactive" : "electronics.abs-active" },
  ];
  return [{ side: "a" as const, lap: pair.a }, ...(pair.b ? [{ side: "b" as const, lap: pair.b }] : [])]
    .map(({ side, lap }) => ({ side, aids: channels.filter(({ id }) => lap.samples.some(sample => typeof sample.values[id] === "boolean")) }))
    .filter(({ aids }) => aids.length > 0);
}

function aidState(value: unknown): "active" | "inactive" | "unavailable" {
  if (typeof value !== "boolean") return "unavailable";
  return value ? "active" : "inactive";
}

function AidLights({ side, aids, reading, compare }: { side: Side; aids: readonly { label: string; id: string }[]; reading: SpectateReading | null; compare: boolean }) {
  return (
    <div className="flex items-center gap-2 font-semibold">
      {compare && <strong style={{ color: lapColor(side) }}>{side.toUpperCase()}</strong>}
      {aids.map(({ label, id }) => {
        const state = aidState(reading?.values[id]);
        return <output key={label} aria-label={compare ? `${side.toUpperCase()} ${label}` : label} aria-live="off" data-aid={label.toLowerCase()} data-aid-side={side} data-aid-state={state} style={{ color: state === "active" ? "var(--status-success)" : "var(--app-text-secondary)" }}>{label}</output>;
      })}
    </div>
  );
}

const roundToMilliseconds = (seconds: number) => Math.round(seconds * 1000) / 1000;

/** The time delta now, and what A gained on B over the last replay second; null where the laps cannot be compared. */
function useTimeDelta(pair: ReplaySession, controller: SpectateController, snapshot: SpectateSnapshot): { delta: number | null; gain: number | null } {
  const channel = useMemo<SpectateChannel | null>(() => pair.b && pair.comparison.traces && pair.comparison.timeDelta
    ? ({
        id: "comparison.time-delta",
        label: "Time delta",
        unit: "s",
        components: [],
        derived: "delta",
        delta: { distance: pair.comparison.traces.distance, values: pair.comparison.timeDelta },
      })
    : null, [pair]);
  const now = channel && channelValue(snapshot.a, channel, "");
  if (!channel || now === null) return { delta: null, gain: null };
  const before = snapshot.time < 1 ? null : channelValue(controller.sample(snapshot.time - 1).a, channel, "");
  // Delta is A − B, so a falling delta means A is gaining on B.
  return { delta: roundToMilliseconds(now), gain: before === null ? null : roundToMilliseconds(before - now) };
}

function trendText(gain: number | null): string {
  if (gain === null) return m.spectate_delta_trend_unavailable();
  if (gain === 0) return m.spectate_delta_trend_steady();
  return gain > 0
    ? m.spectate_delta_trend_gaining({ seconds: gain.toFixed(3) })
    : m.spectate_delta_trend_losing({ seconds: Math.abs(gain).toFixed(3) });
}

function DeltaTrend({ gain }: { gain: number | null }) {
  const text = trendText(gain);
  const value = Math.max(-1, Math.min(1, gain ?? 0));
  const meter = gain === null
    ? { role: "img", "aria-label": text }
    : { role: "meter", "aria-label": m.spectate_delta_trend_label(), "aria-valuemin": -1, "aria-valuemax": 1, "aria-valuenow": value };
  return (
    <div className="flex shrink-0 items-center gap-1.5 self-center" title={text}>
      <div {...meter} aria-valuetext={text} className="relative h-2 w-20 overflow-hidden rounded-sm bg-app-progress-track">
        <div className="absolute inset-y-0" style={{ left: `${50 + Math.min(0, value) * 50}%`, width: `${Math.abs(value) * 50}%`, backgroundColor: gain !== null && gain > 0 ? "var(--status-success)" : "var(--status-danger)" }} />
        <div className="absolute inset-y-0 left-1/2 w-px bg-app-text-muted" />
      </div>
      <span className="text-app-caption text-app-text-secondary">{m.spectate_delta_trend_window()}</span>
    </div>
  );
}

function deltaColor(delta: number | null): string {
  if (delta === null || delta === 0) return "var(--app-text-secondary)";
  return delta < 0 ? "var(--status-success)" : "var(--status-danger)";
}

function DeltaReadout({ delta, gain }: { delta: number | null; gain: number | null }) {
  return (
    <div className="col-span-5 flex flex-wrap items-baseline justify-center gap-2 border-b border-app-border pb-1">
      <span className="text-app-caption text-app-text-secondary">{m.spectate_time_delta()} · A − B</span>
      <output aria-label={`${m.spectate_time_delta()} · A − B`} className="w-[10ch] whitespace-nowrap text-right font-semibold tabular-nums" style={{ color: deltaColor(delta) }}>
        {delta === null ? "—" : `${delta > 0 ? "+" : ""}${delta.toFixed(3)} s`}
      </output>
      <DeltaTrend gain={gain} />
    </div>
  );
}

function LapValues({ compare, a, b, digits }: { compare: boolean; a: number | null; b: number | null; digits?: number }) {
  return (
    <>
      <span style={{ color: lapAColor(compare) }}>{compare ? "A " : ""}{display(a, digits)}</span>
      {compare && <span style={{ color: lapColor("b") }}>B {display(b, digits)}</span>}
    </>
  );
}

function SpeedNeedle({ value, scale, radius }: { value: number | null; scale: number; radius: number }) {
  if (value === null) return null;
  const angle = Math.PI - Math.PI * Math.min(1, Math.max(0, value / scale));
  return <line x1="60" y1="52" x2={60 + Math.cos(angle) * radius} y2={52 - Math.sin(angle) * radius} stroke="currentColor" strokeWidth="2.5" />;
}

/** `a` and `b` are in the driver's speed unit. */
function SpeedGauge({ compare, a, b, scale, unit }: { compare: boolean; a: number | null; b: number | null; scale: number; unit: string }) {
  return (
    <div className="flex min-w-0 flex-col self-stretch text-center @xl/scene:min-w-[132px]">
      <div className="order-last mt-1 text-app-text-secondary sm:whitespace-nowrap">
        {m.spectate_speed()} · {unit}
      </div>
      <svg viewBox="0 0 120 65" className="mx-auto my-auto h-9 w-full max-w-20 shrink-0 sm:h-14 sm:w-28 sm:max-w-none" role="img" aria-label={compare ? m.spectate_speed_readout({ a: display(a), b: display(b), unit }) : m.spectate_speed()}>
        <path d="M17 52A43 43 0 0 1 103 52" fill="none" stroke="var(--app-border-input)" strokeWidth="1.5" />
        <g style={{ color: lapAColor(compare) }}><SpeedNeedle value={a} scale={scale} radius={39} /></g>
        {compare && <g style={{ color: lapColor("b") }}><SpeedNeedle value={b} scale={scale} radius={31} /></g>}
        <circle cx="60" cy="52" r="3" fill="var(--app-text)" />
      </svg>
      <div className="flex justify-center gap-3 tabular-nums">
        <LapValues compare={compare} a={a} b={b} />
      </div>
    </div>
  );
}

interface SteeringProps { compare: boolean; a: number | null; b: number | null; scale: number }

function SteeringWheels({ compare, a, b }: Omit<SteeringProps, "scale">) {
  return (
    <div className={`mx-auto my-auto flex shrink-0 items-center justify-center gap-2 ${compare ? "max-sm:[zoom:0.65]" : ""}`}>
      {a !== null && <div data-replay-steering-wheel="a"><SteeringWheel steer={a} size={44} /></div>}
      {compare && b !== null && <div data-replay-steering-wheel="b"><SteeringWheel steer={b} size={44} /></div>}
    </div>
  );
}

function SteeringBar({ compare, a, b, scale }: SteeringProps) {
  const unit = getTelemetryVariable("inputs.steer").canonicalUnit ?? "";
  const markerX = (value: number) => 16 + (Math.max(-1, Math.min(1, value / scale)) + 1) * 64;
  return (
    <svg viewBox="0 0 160 60" className="mx-auto my-auto h-8 w-full max-w-24 shrink-0 sm:h-12 sm:w-32 sm:max-w-none" role="img" aria-label={compare ? m.spectate_steering_readout({ a: display(a, 2), b: display(b, 2), unit }) : m.spectate_steering()}>
      <path d="M12 30H148M12 26v8m34-6v4m34-11v18m34-11v4m34-6v8" stroke="var(--app-border-input)" />
      {a !== null && <line x1={markerX(a)} x2={markerX(a)} y1="8" y2="29" stroke={lapAColor(compare)} strokeWidth="3" />}
      {compare && b !== null && <line x1={markerX(b)} x2={markerX(b)} y1="31" y2="52" stroke={lapColor("b")} strokeWidth="3" />}
    </svg>
  );
}

function SteeringGauge({ wheels, ...steering }: SteeringProps & { wheels: boolean }) {
  const recorded = steering.a !== null || steering.b !== null;
  return (
    <div className="flex min-w-0 flex-col self-stretch text-center @xl/scene:min-w-[132px]">
      <div className="order-last mt-1 text-app-text-secondary sm:whitespace-nowrap">
        {m.spectate_steering()}
      </div>
      {wheels && recorded ? <SteeringWheels compare={steering.compare} a={steering.a} b={steering.b} /> : <SteeringBar {...steering} />}
      <div className="flex justify-center gap-3 tabular-nums">
        <LapValues compare={steering.compare} a={steering.a} b={steering.b} digits={2} />
      </div>
    </div>
  );
}

export function SpectateInputs({ pair, controller }: { pair: ReplaySession; controller: SpectateController }) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const { a, b } = snapshot;
  const isF1 = pair.gameId === "f1-2025";
  const compare = pair.b !== null;
  const units = useUnits(pair.gameId);
  const analysis = useMemo(() => resolveAnalysisTelemetry(getGame(pair.gameId)), [pair.gameId]);
  const nativeAids = useMemo(() => recordedAids(pair), [pair]);
  const tiresA = useLapTires(pair, "a", a);
  const tiresB = useLapTires(pair, "b", b);
  const tires = compare ? [tiresA, tiresB] : [tiresA];
  const { delta, gain } = useTimeDelta(pair, controller, snapshot);
  const speed = (reading: SpectateReading | null) => {
    const value = number(reading, "motion.speed");
    return value === null ? null : units.speed(value);
  };
  const speedScale = useMemo(() => largestRecorded(pair, "motion.speed", units.speed), [pair, units]);
  const steeringScale = useMemo(() => largestRecorded(pair, "inputs.steer", Math.abs), [pair]);
  return (
    <section
      className="relative z-20 mx-auto my-3 grid sm:absolute sm:bottom-3 sm:left-1/2 sm:m-0 sm:-translate-x-1/2 w-[calc(100%-1.5rem)] max-w-[calc(100%-1.5rem)] grid-cols-[minmax(0,1fr)_minmax(0,1fr)_max-content_max-content_max-content] items-end gap-1 overflow-x-auto rounded-md border border-app-border bg-app-bg/80 px-2 py-1.5 text-app-caption backdrop-blur-md sm:w-max @xl/scene:grid-cols-[minmax(132px,1fr)_minmax(132px,1fr)_max-content_max-content_max-content] @xl/scene:gap-3 sm:px-3 sm:py-2 sm:text-app-label"
      aria-label={compare ? m.spectate_inputs() : m.overlay_inputs()}
      data-spectate-inputs=""
    >
      {compare && <DeltaReadout delta={delta} gain={gain} />}
      <SpeedGauge compare={compare} a={speed(a)} b={speed(b)} scale={speedScale} unit={units.speedLabel} />
      <SteeringGauge wheels={isF1} compare={compare} a={number(a, "inputs.steer")} b={number(b, "inputs.steer")} scale={steeringScale} />
      <div className="flex min-w-6 flex-col self-stretch text-center text-app-text-secondary sm:min-w-[42px]">
        <div className="order-last mt-1 whitespace-nowrap">{m.spectate_gear()}</div>
        <div className="flex flex-1 flex-col items-center justify-center gap-0.5 whitespace-nowrap font-semibold tabular-nums">
          <LapValues compare={compare} a={number(a, "inputs.gear")} b={number(b, "inputs.gear")} />
        </div>
      </div>
      <Pedal label={m.spectate_brake()} keyName="inputs.brake" a={a} b={b} single={!compare} />
      <Pedal label={m.spectate_throttle()} keyName="inputs.accel" a={a} b={b} single={!compare} />
      <div className="col-span-5 flex min-w-0 flex-wrap items-center justify-center gap-x-4 gap-y-1 border-t border-app-border pt-1">
        {isF1 && <BatteryModeRail a={a} b={b} single={!compare} />}
        {nativeAids.map(({ side, aids }) => <AidLights key={side} side={side} aids={aids} reading={snapshot[side]} compare={compare} />)}
        <div role="group" aria-label={m.spectate_balance()} className="flex items-center justify-center gap-2 text-app-caption" title={m.dataguide_desc_balance()}>
          <span className="text-app-text-secondary">{m.spectate_balance()}</span>
          <div className="flex items-center gap-2">
            {tires.map(({ side, reading }) => <BalanceReadout key={side} side={side} balance={reading && resolveBalance(reading, balanceMetric(pair.gameId, analysis.balance, reading))} compare={compare} />)}
          </div>
        </div>
        <div role="group" aria-label={m.analyse_dynamics_traction()} className="flex items-center justify-center gap-2 text-app-caption" title={tiresA.estimatedGeometry || tiresB.estimatedGeometry ? AMS2_POLO_GEOMETRY_DISCLOSURE : undefined}>
          <span className="text-app-text-secondary">{m.analyse_dynamics_traction()}</span>
          {tires.map(({ side, reading, slipAngles }) => <TractionRail key={side} reading={reading} analysis={analysis} slipAngles={slipAngles} side={side} compare={compare} />)}
        </div>
      </div>
    </section>
  );
}
