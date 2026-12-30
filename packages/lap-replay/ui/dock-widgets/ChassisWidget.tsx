import { useMemo, type CSSProperties } from "react";
import { getGame } from "@raceiq/shared/games/registry";
import type { AnalysisTelemetryModel } from "@raceiq/shared/games/types";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import { frontRearHeave, leftRightHeave, normalizeTravelToStops, suspensionHeave, type SuspensionHeaveProfile } from "@raceiq/scene-3d/suspension";
import { resolveTireStatuses, tireTempColor, type TireState } from "@raceiq/scene-3d/vehicle-dynamics";
import { m } from "@raceiq/client-platform/messages";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import type { ReplaySession, SpectateLap, SpectateReading, SpectateSnapshot } from "@raceiq/lap-replay-contracts";
import { resolveLapSuspension, type LapSuspension } from "../replay-suspension";
import { EMPTY_VALUE } from "@raceiq/shared/core/delta-format";
import { LAP_COLORS, SINGLE_COLOR, WHEEL_LABELS } from "./charts";
import { isSliding } from "./readings";

interface Props { pair: ReplaySession; snapshot: SpectateSnapshot }
type Side = "a" | "b";

/** Heave past this share of the lap's usual swing reads as the car leaning that way. */
const LEAN_SHARE = 0.3;
/** Spring travel, 0..1 with 1 compressed, from which a wheel is on its bump stop. */
const BUMP_STOP = 0.97;
const SPRING_LONGEST = 40, SPRING_SHORTEST = 12, COILS = 6;
const TIRES = [
  { x: 72, y: 52, springX: 42, armFrom: 51, armTo: 72 },
  { x: 148, y: 52, springX: 198, armFrom: 189, armTo: 168 },
  { x: 72, y: 128, springX: 42, armFrom: 51, armTo: 72 },
  { x: 148, y: 128, springX: 198, armFrom: 189, armTo: 168 },
] as const;
const UNKNOWN = "var(--app-border-hover)";

interface LapSwing { suspension: LapSuspension; swing: number | null }
const swingByLap = new WeakMap<SpectateLap, LapSwing>();
/** The lap's 95th-percentile single-wheel heave in metres: how far a spring usually moves either side of its median. */
function lapSwing(lap: SpectateLap, gameId: ReplaySession["gameId"]): LapSwing {
  const cached = swingByLap.get(lap);
  const suspension = resolveLapSuspension(cached?.suspension ?? null, lap.samples, gameId);
  if (cached && cached.suspension === suspension) return cached;
  const heave = [0, 0, 0, 0], peaks: number[] = [];
  for (const sample of lap.samples) {
    if (suspensionHeave(sample.values["suspension.suspension-travel-m"], suspension.profile, heave)) peaks.push(Math.max(...heave.map(Math.abs)));
  }
  peaks.sort((x, y) => x - y);
  const peak = peaks[Math.round(0.95 * (peaks.length - 1))];
  const result = { suspension, swing: peak && peak > 0 ? peak : null };
  swingByLap.set(lap, result);
  return result;
}

type Lean = "front" | "rear" | "left" | "right" | "level";
interface CarState {
  /** Per wheel, -1 fully extended past its usual swing, 0 at its median, 1 compressed past it. */
  springs: readonly (number | null)[];
  heaveMm: readonly (number | null)[];
  bumpStop: readonly boolean[];
  /** Where the weight sits, -1..1: x toward the right, y toward the rear. */
  weight: { x: number; y: number } | null;
  lean: Lean | null;
  temps: readonly number[] | null;
  statuses: readonly (TireState | null)[];
}

const clampUnit = (value: number) => Math.max(-1, Math.min(1, value));

/** Per-wheel temperatures from the channel the game's analysis model binds; none when the game records no tire temperature. */
function wheelTemps(values: SpectateReading["values"] | undefined, analysis: AnalysisTelemetryModel): readonly number[] | null {
  const metric = analysis.tireTemperature;
  const raw = values && metric.source !== "unavailable" && metric.binding?.kind === "value" ? values[metric.binding.semanticId] : undefined;
  return Array.isArray(raw) && raw.length >= 4 && raw.slice(0, 4).every((value) => typeof value === "number" && Number.isFinite(value)) ? raw as number[] : null;
}

/** Only a recorded bumpstop position (AC EVO setups) marks a wheel on its stop; a display travel range alone does not. */
function bumpStops(raw: unknown, lap: SpectateLap, profile: SuspensionHeaveProfile | null): readonly boolean[] {
  const stops = "suspensionStops" in lap.replay ? lap.replay.suspensionStops : null;
  const travel = stops ? normalizeTravelToStops(raw, profile, stops.bumpstopM) : null;
  return [0, 1, 2, 3].map((wheel) => travel !== null && travel[wheel]! >= BUMP_STOP);
}

/** frontRear and leftRight are heave differences as shares of the lap's usual swing. */
function leanOf(frontRear: number, leftRight: number): Lean {
  if (Math.max(Math.abs(frontRear), Math.abs(leftRight)) < LEAN_SHARE) return "level";
  if (Math.abs(frontRear) >= Math.abs(leftRight)) return frontRear > 0 ? "front" : "rear";
  return leftRight > 0 ? "left" : "right";
}
const NO_WHEELS = [null, null, null, null] as const;

function carState(reading: SpectateReading | undefined, lap: SpectateLap | null, gameId: ReplaySession["gameId"], analysis: AnalysisTelemetryModel): CarState {
  const values = reading?.values;
  const temps = wheelTemps(values, analysis);
  const statuses = reading ? resolveTireStatuses(reading, analysis) : NO_WHEELS;
  const empty: CarState = { springs: NO_WHEELS, heaveMm: NO_WHEELS, bumpStop: [false, false, false, false], weight: null, lean: null, temps, statuses };
  if (!values || !lap) return empty;
  const { suspension, swing } = lapSwing(lap, gameId);
  const heave = [0, 0, 0, 0];
  const raw = values["suspension.suspension-travel-m"];
  if (!swing || !suspensionHeave(raw, suspension.profile, heave)) return empty;
  // Front-minus-rear and left-minus-right heave, as shares of the lap's usual swing.
  const frontRear = clampUnit(frontRearHeave(heave) / swing), leftRight = clampUnit(leftRightHeave(heave) / swing);
  return {
    springs: heave.map((value) => clampUnit(value / swing)),
    heaveMm: heave.map((value) => value * 1000),
    bumpStop: bumpStops(raw, lap, suspension.profile),
    weight: { x: -leftRight, y: -frontRear },
    lean: leanOf(frontRear, leftRight), temps, statuses,
  };
}

/** A coil between a top plate and the wheel's base line; shorter as the wheel compresses. */
function Spring({ x, base, compression, color }: { x: number; base: number; compression: number | null; color: string }) {
  const share = compression === null ? 0.5 : (compression + 1) / 2;
  const length = SPRING_LONGEST - share * (SPRING_LONGEST - SPRING_SHORTEST);
  const top = base - length, pitch = length / (COILS * 2);
  let path = `M${x} ${top}`;
  for (let step = 1; step <= COILS * 2; step++) path += `L${x + (step % 2 ? 6 : -6)} ${top + pitch * step - pitch / 2}`;
  path += `L${x} ${base}`;
  return <g data-chassis-spring-length={Math.round(length)}>
    <path d={`M${x - 9} ${top}h18M${x - 9} ${base}h18`} stroke={color} strokeWidth="2.5" strokeLinecap="round" />
    <path d={path} fill="none" stroke={color} strokeWidth="1.75" strokeLinejoin="round" />
  </g>;
}

/** A wheel's spring with its connecting arm. */
function SpringCorner({ wheel, state }: { wheel: number; state: CarState }) {
  const { springX, armFrom, armTo, y } = TIRES[wheel]!;
  const base = y + 36;
  const compression = state.springs[wheel] ?? null;
  const idleColor = compression === null ? UNKNOWN : "var(--app-text-secondary)";
  return <>
    <Spring x={springX} base={base} compression={compression} color={state.bumpStop[wheel] ? "var(--balance-negative)" : idleColor} />
    <path d={`M${armFrom} ${base - 2}H${armTo}`} stroke="var(--app-border-hover)" strokeWidth="1" />
  </>;
}

interface TireProps { wheel: number; status: TireState | null; temp: number | null; tireColor: (temp: number) => string }

/** A tire colored by temperature and outlined while it locks, spins or slides. */
function Tire({ wheel, status, temp, tireColor }: TireProps) {
  const { x, y } = TIRES[wheel]!;
  const slip = isSliding(status) ? status : null;
  return <>
    <rect x={x} y={y} width="20" height="36" rx="5" fill={temp === null ? UNKNOWN : tireColor(temp)} />
    {slip && <rect x={x - 4} y={y - 4} width="28" height="44" rx="8" fill="none" stroke={slip.color} strokeWidth="2" strokeDasharray="4 3" />}
  </>;
}

interface ReadoutProps { wheel: number; state: CarState; formatTemp: (temp: number) => number; bumpLabel: string; slipText: (label: TireState["label"]) => string }

function heaveText(heave: number | null) {
  return heave === null ? EMPTY_VALUE : `${heave > 0 ? "+" : ""}${Math.round(heave)} mm`;
}

function TireReadout({ wheel, state, formatTemp, slipText }: Omit<ReadoutProps, "bumpLabel">) {
  const temp = state.temps?.[wheel] ?? null;
  const status = state.statuses[wheel] ?? null;
  const slip = isSliding(status) ? status : null;
  return <span className={`flex flex-wrap gap-x-1 ${wheel % 2 === 0 ? "justify-end" : "justify-start"}`}>
    <span className="font-semibold text-app-text">{temp === null ? EMPTY_VALUE : `${Math.round(formatTemp(temp))}°`}</span>
    {slip && <span className="font-bold" style={{ color: slip.color }}>{slipText(slip.label)}</span>}
  </span>;
}

/** HTML text for one wheel, level with its tire: temperature and slip state, then heave in mm or the bump-stop warning. */
function WheelReadout({ wheel, state, formatTemp, bumpLabel, slipText }: ReadoutProps) {
  const left = wheel % 2 === 0;
  const bump = state.bumpStop[wheel]!;
  return <div className={`absolute inset-x-0 flex -translate-y-1/2 flex-col gap-0.5 text-[11px] leading-[13px] ${left ? "items-end pr-1 text-right" : "items-start pl-1 text-left"}`} style={{ top: wheel < 2 ? "35%" : "73%", fontVariantNumeric: "tabular-nums" }}>
    <TireReadout wheel={wheel} state={state} formatTemp={formatTemp} slipText={slipText} />
    <span style={{ color: bump ? "var(--balance-negative)" : "var(--app-text-muted)" }}>{bump ? bumpLabel : heaveText(state.heaveMm[wheel] ?? null)}</span>
  </div>;
}

/** Screen-reader text for one car: its lean, then each wheel's temperature, heave or bump stop, and tire state. */
function carSummary(state: CarState, lean: string, formatTemp: (temp: number) => number, bumpLabel: string, slipText: (label: TireState["label"]) => string): string {
  const wheels = WHEEL_LABELS.map((name, wheel) => {
    const temp = state.temps?.[wheel];
    const heave = state.heaveMm[wheel];
    const spring = state.bumpStop[wheel] ? bumpLabel : heave == null ? null : `${Math.round(heave)} mm`;
    const status = state.statuses[wheel];
    return [name, temp == null ? null : `${Math.round(formatTemp(temp))}°`, spring, status ? slipText(status.label) : null].filter(Boolean).join(" ");
  });
  return [lean, ...wheels].join("; ");
}

function Swatch({ className, style }: { className: string; style: CSSProperties }) {
  return <span aria-hidden className={`inline-block shrink-0 ${className}`} style={style} />;
}

/** One top-down car per lap: springs drawn to their compression, tires colored by temperature and labeled when they slip, and a dot where the weight sits. */
export function Chassis({ pair, snapshot }: Props) {
  const units = useUnits(pair.gameId);
  const game = getGame(pair.gameId);
  const tireColor = (temp: number) => tireTempColor(temp, game.tireTempThresholds);
  const analysis = useMemo(() => resolveAnalysisTelemetry(game), [game]);
  const cars = (pair.b
    ? [{ side: "a" as Side, label: "A", color: LAP_COLORS.a, reading: snapshot.a ?? undefined, lap: pair.a }, { side: "b" as Side, label: "B", color: LAP_COLORS.b, reading: snapshot.b ?? undefined, lap: pair.b }]
    : [{ side: "a" as Side, label: "", color: SINGLE_COLOR, reading: snapshot.a ?? undefined, lap: pair.a }])
    .map((car) => ({ ...car, state: carState(car.reading, car.lap, pair.gameId, analysis) }));
  const leans: Record<Lean, string> = {
    front: m.spectate_chassis_load_front(), rear: m.spectate_chassis_load_rear(), left: m.spectate_chassis_load_left(), right: m.spectate_chassis_load_right(), level: m.spectate_chassis_load_level(),
  };
  const slipTexts: Record<TireState["label"], string> = {
    LOCK: m.spectate_chassis_state_lock(), SPIN: m.spectate_chassis_state_spin(), SLIDE: m.spectate_chassis_state_slide(),
    IDLE: "", SLIP: "", GRIP: "",
  };
  const slipText = (label: TireState["label"]) => slipTexts[label];
  const bumpLabel = m.spectate_chassis_bump_stop();
  return <div className="@container flex min-h-0 flex-1 flex-col">
    <div className="flex min-h-0 flex-1 flex-col gap-2 @[30rem]:flex-row @[30rem]:gap-4">
      {cars.map(({ side, label, color, state }) => <div key={side} data-chassis-car={side} data-chassis-lean={state.lean ?? "unavailable"} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-baseline justify-center gap-1.5 text-[11px] leading-4">
          {label && <span className="font-bold tracking-[0.06em]" style={{ color }}>{label}</span>}
          <span data-chassis-value="lean" className="truncate font-semibold text-app-text">{state.lean ? leans[state.lean] : EMPTY_VALUE}</span>
        </div>
        <div className="flex min-h-20 flex-1 justify-center">
          <div className="relative min-w-0 flex-1">
            {[0, 2].map((wheel) => <WheelReadout key={wheel} wheel={wheel} state={state} formatTemp={units.temp} bumpLabel={bumpLabel} slipText={slipText} />)}
          </div>
          <div className="aspect-[9/10] h-full max-w-[46%] shrink-0">
            <svg role="img" aria-label={carSummary(state, state.lean ? leans[state.lean] : EMPTY_VALUE, units.temp, bumpLabel, slipText)} viewBox="30 0 180 200" preserveAspectRatio="xMidYMid meet" className="h-full w-full">
              <path d="M120 6l-7 10h14z" fill="var(--app-border-hover)" />
              <rect x="100" y="22" width="40" height="164" rx="16" fill="var(--app-surface)" stroke="var(--app-border-hover)" strokeWidth="1.5" />
              <path d="M92 70h56M92 146h56" stroke="var(--app-border-hover)" strokeWidth="1.5" />
              <path d="M120 40v128M104 104h32" stroke="var(--app-border)" strokeWidth="1" strokeDasharray="2 3" />
              {state.weight && <g data-chassis-weight="">
                <circle cx={120 + state.weight.x * 14} cy={104 + state.weight.y * 56} r="8" fill={color} fillOpacity="0.25" stroke={color} strokeWidth="2" />
                <circle cx={120 + state.weight.x * 14} cy={104 + state.weight.y * 56} r="2.5" fill={color} />
              </g>}
              {TIRES.map((_, wheel) => <g key={wheel} data-chassis-wheel={WHEEL_LABELS[wheel]} data-chassis-tire-state={state.statuses[wheel]?.label ?? "unavailable"} data-chassis-bump-stop={state.bumpStop[wheel] ? "" : undefined}>
                <SpringCorner wheel={wheel} state={state} />
                <Tire wheel={wheel} status={state.statuses[wheel] ?? null} temp={state.temps?.[wheel] ?? null} tireColor={tireColor} />
              </g>)}
            </svg>
          </div>
          <div className="relative min-w-0 flex-1">
            {[1, 3].map((wheel) => <WheelReadout key={wheel} wheel={wheel} state={state} formatTemp={units.temp} bumpLabel={bumpLabel} slipText={slipText} />)}
          </div>
        </div>
      </div>)}
    </div>
    <p className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-0.5 pt-1 text-center text-[11px] leading-4 text-app-text-muted">
      <span className="inline-flex items-center gap-1"><Swatch className="h-1.5 w-3 rounded-sm" style={{ background: "var(--app-text-secondary)" }} />{m.spectate_chassis_compressed()}</span>
      <span className="inline-flex items-center gap-1"><Swatch className="h-3.5 w-3 rounded-sm" style={{ background: "var(--app-text-secondary)" }} />{m.spectate_chassis_extended()}</span>
      <span className="inline-flex items-center gap-1">{cars.map(({ side, color }) => <Swatch key={side} className="size-2 rounded-full" style={{ background: color }} />)}{m.spectate_chassis_weight()}</span>
    </p>
  </div>;
}
