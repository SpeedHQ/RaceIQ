import { useCallback, useMemo, type ReactNode } from "react";
import { Disc, TrendingDown, TrendingUp, Wind, Zap, type LucideIcon } from "lucide-react";
import { getGame } from "@raceiq/shared/games/registry";
import { EMPTY_VALUE, formatSignedSeconds } from "@raceiq/shared/core/delta-format";
import type { AnalysisTelemetryModel } from "@raceiq/shared/games/types";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import { balanceColor, resolveTireStatuses, tireTempColor } from "@raceiq/scene-3d/vehicle-dynamics";
import { useMessages, useUnits } from "../host";
import type { ReplaySession, SpectateController, SpectateSegment, SpectateSnapshot } from "@raceiq/lap-replay-contracts";
import { combinedG, PEDAL_SCALE, windowIndexAt } from "../spectate-analytics";
import type { BasicsWidget as BasicsWidgetId } from "./catalog";
import { ChartArea, LAP_COLORS, LayeredCanvas, ScopeHeading, SINGLE_COLOR, WHEEL_LABELS, WIDGET_ROOT, type Draw } from "./charts";
import { coachVerdict, type CoachFindingKind } from "./coach";
import { formatEnergy, isSliding, liveReading, sharedReadings, sharedWindows, type LiveBalance, type LiveReading } from "./readings";
import { readNumber, segmentOffset, segmentSpan, type Values } from "./segment-data";

interface Props { pair: ReplaySession; controller: SpectateController; segments: readonly SpectateSegment[]; snapshot: SpectateSnapshot }
type Side = "a" | "b";
interface Car { side: Side; label: string; color: string; live: LiveReading | null; values: Values | undefined }

/** Both laps' readings at the cursor, on the same section windows the section stats use. */
function useCursor({ pair, segments, snapshot }: Props) {
  const windows = useMemo(() => sharedWindows(pair.a.trackLengthM ?? pair.comparison.traces?.distance.at(-1) ?? pair.a.distance, segments), [pair, segments]);
  const a = useMemo(() => sharedReadings(pair.a, windows, pair.gameId), [pair.a, windows, pair.gameId]);
  const b = useMemo(() => pair.b ? sharedReadings(pair.b, windows, pair.gameId) : null, [pair.b, windows, pair.gameId]);
  const cursorA = snapshot.a?.distance ?? null, cursorB = snapshot.b?.distance ?? cursorA;
  const distanceA = cursorA === null ? null : cursorA + a.origin;
  const distanceB = !b || cursorB === null ? null : cursorB + b.origin;
  const index = windowIndexAt(windows, distanceA);
  const liveA = liveReading(a, index, distanceA);
  const liveB = b ? liveReading(b, index, distanceB) : null;
  const cars: Car[] = b
    ? [{ side: "a", label: "A", color: LAP_COLORS.a, live: liveA, values: snapshot.a?.values }, { side: "b", label: "B", color: LAP_COLORS.b, live: liveB, values: snapshot.b?.values }]
    : [{ side: "a", label: "", color: SINGLE_COLOR, live: liveA, values: snapshot.a?.values }];
  return { windows, index, a, b, distanceA, distanceB, cars };
}

const HISTORY_SECONDS = 4, HISTORY_STEPS = 72, VALUE_GUTTER = 62, LANE_TOP = 18, LANE_BOTTOM = 8;
interface PedalLane { id: "throttle" | "brake" | "steer"; label: string; tint: string; centered: boolean; read: (values: Values) => number | null; text: (values: Values) => string | null }
/** The last few seconds of each pedal and the steering as traces, so the shape of an input reads as well as its value. */
function Pedals(props: Props) {
  const m = useMessages();
  const { pair, controller, snapshot } = props;
  const { cars } = useCursor(props);
  const lanes = useMemo(() => {
    const laps = pair.b ? [pair.a, pair.b] : [pair.a];
    const recorded = (id: string) => laps.some((lap) => lap.samples.some((sample) => readNumber(sample.values, id) !== null));
    let steerReach = 0;
    for (const lap of laps) for (const sample of lap.samples) steerReach = Math.max(steerReach, Math.abs(readNumber(sample.values, "inputs.steer") ?? 0));
    const pedal = (id: string) => (values: Values) => { const raw = readNumber(values, id); return raw === null ? null : Math.max(0, Math.min(1, raw / PEDAL_SCALE)); };
    const percent = (read: (values: Values) => number | null) => (values: Values) => { const value = read(values); return value === null ? null : `${Math.round(value * 100)}%`; };
    const throttle = pedal("inputs.accel"), brake = pedal("inputs.brake");
    // The recorded steering value is the game's input, not a wheel angle: the trace is scaled to the lap's largest input.
    const steer = (values: Values) => { const raw = readNumber(values, "inputs.steer"); return raw === null || steerReach <= 0 ? null : raw / steerReach; };
    const all: (PedalLane | false)[] = [
      recorded("inputs.accel") && { id: "throttle", label: m.chart_throttle(), tint: "var(--ch-throttle)", centered: false, read: throttle, text: percent(throttle) },
      recorded("inputs.brake") && { id: "brake", label: m.chart_brake(), tint: "var(--ch-brake)", centered: false, read: brake, text: percent(brake) },
      recorded("inputs.steer") && { id: "steer", label: m.analyse_chart_steering(), tint: "var(--ch-steer)", centered: true, read: steer, text: percent(steer) },
    ];
    return all.filter((lane): lane is PedalLane => lane !== false);
  }, [pair, m]);
  const time = snapshot.time;
  const history = useMemo(() => {
    const out: { at: number; a: Values | undefined; b: Values | undefined }[] = [];
    for (let step = 0; step <= HISTORY_STEPS; step++) {
      const at = time - (HISTORY_STEPS - step) * HISTORY_SECONDS / HISTORY_STEPS;
      if (at < 0) continue;
      const sample = controller.sample(at, false);
      out.push({ at: step / HISTORY_STEPS, a: sample.a?.values, b: sample.b?.values });
    }
    return out;
  }, [controller, time]);
  const laneFrame = (row: number, width: number, height: number) => {
    const laneHeight = height / lanes.length;
    return { x: 0, y: row * laneHeight + LANE_TOP, width: Math.max(1, width - VALUE_GUTTER), height: Math.max(1, laneHeight - LANE_TOP - LANE_BOTTOM) };
  };
  const base = useCallback<Draw>((ctx, width, height) => {
    ctx.strokeStyle = "var(--app-border)";
    ctx.lineWidth = 1;
    lanes.forEach((lane, row) => {
      const frame = laneFrame(row, width, height);
      for (const y of lane.centered ? [frame.y, frame.y + frame.height / 2, frame.y + frame.height] : [frame.y, frame.y + frame.height]) {
        ctx.globalAlpha = y === frame.y + frame.height / 2 ? 1 : 0.6;
        ctx.beginPath(); ctx.moveTo(frame.x, Math.round(y) + 0.5); ctx.lineTo(frame.x + frame.width, Math.round(y) + 0.5); ctx.stroke();
      }
    });
    ctx.globalAlpha = 1;
  }, [lanes]);
  const overlay = useCallback<Draw>((ctx, width, height) => {
    lanes.forEach((lane, row) => {
      const frame = laneFrame(row, width, height);
      const toY = (value: number) => lane.centered ? frame.y + frame.height / 2 - Math.max(-1, Math.min(1, value)) * frame.height / 2 : frame.y + frame.height - value * frame.height;
      const floor = lane.centered ? frame.y + frame.height / 2 : frame.y + frame.height;
      for (const side of pair.b ? ["b", "a"] as const : ["a"] as const) {
        const points = history.flatMap((entry) => { const values = entry[side]; const value = values ? lane.read(values) : null; return value === null ? [] : [[frame.x + entry.at * frame.width, toY(value)] as const]; });
        if (points.length < 2) continue;
        ctx.beginPath();
        points.forEach(([x, y], at) => at ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
        ctx.strokeStyle = pair.b ? LAP_COLORS[side] : lane.tint;
        ctx.lineWidth = 1.75;
        ctx.globalAlpha = 1;
        ctx.stroke();
        ctx.lineTo(points.at(-1)![0], floor); ctx.lineTo(points[0]![0], floor); ctx.closePath();
        ctx.fillStyle = pair.b ? LAP_COLORS[side] : lane.tint;
        ctx.globalAlpha = 0.14;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    });
  }, [lanes, history, pair.b]);
  return <>
    <ChartArea minHeight={lanes.length * 56}>
      <LayeredCanvas base={base} overlay={overlay} label={lanes.map((lane) => lane.label).join(", ")}>
        <div className="absolute inset-0 grid" style={{ gridTemplateRows: `repeat(${lanes.length}, minmax(0, 1fr))` }}>
          {lanes.map((lane) => <div key={lane.id} className="flex items-start justify-between gap-2">
            <span className="text-app-label text-app-text-secondary">{lane.label}</span>
            <span className="grid justify-items-end pt-4 text-app-detail font-semibold tabular-nums leading-tight" style={{ width: VALUE_GUTTER }}>
              {cars.map((car) => <span key={car.side} data-basics-car={car.side} data-basics-value={lane.id} style={{ color: pair.b ? car.color : undefined }}>{car.label && <span className="pr-1">{car.label}</span>}{(car.values && lane.text(car.values)) ?? EMPTY_VALUE}</span>)}
            </span>
          </div>)}
        </div>
      </LayeredCanvas>
    </ChartArea>
    <div className="flex shrink-0 justify-between pt-1 text-app-caption tabular-nums text-app-text-muted" style={{ paddingRight: VALUE_GUTTER }}>
      <span>−{HISTORY_SECONDS} s</span><span className="text-app-text-secondary">{m.spectate_analytics_now()}</span>
    </div>
  </>;
}

const GRIP_NEAR = 0.7, GRIP_LIMIT = 0.95, GRIP_TOP = 1.05;
/** Grip through the section as a curve, and both laps' grip right now on one zoned scale. */
function GripGauge(props: Props) {
  const m = useMessages();
  const { pair } = props;
  const { windows, index, a, b, distanceA, distanceB, cars } = useCursor(props);
  const window = windows[index];
  const zone = (usage: number) => usage >= GRIP_LIMIT ? m.spectate_grip_limit() : usage >= GRIP_NEAR ? m.spectate_grip_near() : m.spectate_live_grip_used();
  const curves = useMemo(() => {
    if (!window) return [];
    const span = segmentSpan(window, a.ordered[index] ?? []);
    if (span <= 0) return [];
    return (b ? [["a", a], ["b", b]] as const : [["a", a]] as const).map(([side, lap]) => ({
      side, span, origin: lap.origin,
      points: lap.lapPeakG ? (lap.ordered[index] ?? []).flatMap((sample) => { const g = combinedG(sample); return g === null ? [] : [[segmentOffset(window, lap.origin, sample.distance) / span, g / lap.lapPeakG!] as const]; }) : [],
    }));
  }, [window, index, a, b]);
  const toY = (height: number, usage: number) => 2 + (height - 4) * (1 - Math.min(GRIP_TOP, usage) / GRIP_TOP);
  const base = useCallback<Draw>((ctx, width, height) => {
    ctx.lineWidth = 1;
    for (const [level, color] of [[0, "var(--app-border)"], [GRIP_NEAR, "var(--status-warning)"], [GRIP_LIMIT, "var(--status-danger)"]] as const) {
      ctx.strokeStyle = color;
      ctx.globalAlpha = level ? 0.5 : 1;
      ctx.setLineDash(level ? [3, 4] : []);
      const y = Math.round(toY(height, level)) + 0.5;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.75;
    for (const curve of [...curves].reverse()) {
      ctx.strokeStyle = pair.b ? LAP_COLORS[curve.side] : SINGLE_COLOR;
      ctx.beginPath();
      curve.points.forEach(([x, usage], at) => at ? ctx.lineTo(x * width, toY(height, usage)) : ctx.moveTo(x * width, toY(height, usage)));
      ctx.stroke();
    }
  }, [curves, pair.b]);
  const overlay = useCallback<Draw>((ctx, width, height) => {
    if (!window) return;
    ctx.lineWidth = 1;
    for (const curve of curves) {
      const distance = curve.side === "a" ? distanceA : distanceB;
      if (distance === null) continue;
      const x = Math.round(segmentOffset(window, 0, distance) / curve.span * width) + 0.5;
      ctx.strokeStyle = pair.b ? LAP_COLORS[curve.side] : "var(--app-text)";
      ctx.globalAlpha = 0.8;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }, [curves, window, distanceA, distanceB, pair.b]);
  const mark = (usage: number) => `${Math.min(100, usage / GRIP_TOP * 100)}%`;
  return <>
    <ScopeHeading scope={!window ? m.spectate_analytics_outside() : window.name || m.label_lap()} />
    <ChartArea minHeight={48}><LayeredCanvas base={base} overlay={overlay} label={m.spectate_widget_grip_gauge()} /></ChartArea>
    <div className="flex shrink-0 justify-between gap-3 pt-2">
      {cars.map((car) => {
        const usage = car.live?.gripUsage ?? null;
        return <div key={car.side} data-basics-car={car.side} className="flex min-w-0 items-baseline gap-2 even:flex-row-reverse">
          <span className="text-2xl font-semibold leading-none tabular-nums" data-basics-value="grip" style={{ color: car.color }}>{usage === null ? EMPTY_VALUE : `${Math.round(usage * 100)}%`}</span>
          <span className="truncate text-app-text-secondary" data-basics-value="grip-zone">{usage === null ? "" : zone(usage)}</span>
        </div>;
      })}
    </div>
    <div aria-hidden className="relative mt-2 h-2.5 shrink-0">
      <div className="absolute inset-0 flex gap-0.5">
        <span className="rounded-sm bg-app-progress-track" style={{ width: mark(GRIP_NEAR) }} />
        <span className="rounded-sm opacity-40" style={{ width: mark(GRIP_LIMIT - GRIP_NEAR), background: "var(--status-warning)" }} />
        <span className="flex-1 rounded-sm opacity-60" style={{ background: "var(--status-danger)" }} />
      </div>
      {cars.map((car) => car.live?.gripUsage == null ? null : <span key={car.side} className="absolute w-[3px] -translate-x-1/2 rounded-full" style={{ left: mark(car.live.gripUsage), background: car.color, ...(pair.b ? (car.side === "a" ? { top: -4, bottom: "50%" } : { top: "50%", bottom: -4 }) : { top: -4, bottom: -4 }) }} />)}
    </div>
    <div aria-hidden className="relative h-4 shrink-0 pt-1 text-app-caption text-app-text-muted">
      <span className="absolute left-0 tabular-nums">0%</span>
      <span className="absolute right-0">{m.spectate_grip_limit()}</span>
    </div>
  </>;
}

const TIRES = [{ x: 62, y: 34, left: true }, { x: 118, y: 34, left: false }, { x: 62, y: 118, left: true }, { x: 118, y: 118, left: false }] as const;
/** Per-wheel temperatures from the channel the game's analysis model binds; none when the game records no tire temperature. */
function wheelTemps(values: Readonly<Record<string, unknown>> | undefined, analysis: AnalysisTelemetryModel): readonly number[] | null {
  const metric = analysis.tireTemperature;
  const raw = values && metric.source !== "unavailable" && metric.binding?.kind === "value" ? values[metric.binding.semanticId] : undefined;
  return Array.isArray(raw) && raw.length >= 4 && raw.slice(0, 4).every((value) => typeof value === "number" && Number.isFinite(value)) ? raw as number[] : null;
}
const UNKNOWN_TIRE = "var(--app-border-hover)";
/** One top-down car per lap: each tire coloured by temperature, sliding tires outlined, and every tire placed on the game's temperature scale. */
function TirePicture(props: Props) {
  const m = useMessages();
  const units = useUnits(props.pair.gameId);
  const { cars } = useCursor(props);
  const thresholds = getGame(props.pair.gameId).tireTempThresholds;
  const names: Record<LiveBalance, string> = { understeer: m.dynamics_state_understeer(), neutral: m.dynamics_state_neutral(), oversteer: m.dynamics_state_oversteer() };
  const hints: Record<LiveBalance, string> = { understeer: m.spectate_balance_hint_understeer(), neutral: m.spectate_balance_hint_neutral(), oversteer: m.spectate_balance_hint_oversteer() };
  const analysis = useMemo(() => resolveAnalysisTelemetry(getGame(props.pair.gameId)), [props.pair.gameId]);
  const summary = (label: string, temps: readonly number[] | null, balance: LiveBalance | null) => {
    const wheels = temps ? WHEEL_LABELS.map((name, wheel) => `${name} ${Math.round(units.temp(temps[wheel]!))}°`).join(", ") : EMPTY_VALUE;
    const details = [wheels, balance ? `${names[balance]}. ${hints[balance]}` : null].filter(Boolean).join("; ");
    return label ? m.spectate_basics_lap_summary({ lap: label, details }) : details;
  };
  const band = thresholds.warm - thresholds.cold;
  const scaleMin = thresholds.cold - band, scaleSpan = thresholds.hot + band - scaleMin;
  const at = (temp: number) => `${Math.max(0, Math.min(1, (temp - scaleMin) / scaleSpan)) * 100}%`;
  const zones = [
    { label: m.dataguide_cold(), from: scaleMin, to: thresholds.cold },
    { label: m.dataguide_optimal(), from: thresholds.cold, to: thresholds.warm },
    { label: m.dataguide_hot(), from: thresholds.warm, to: scaleMin + scaleSpan },
  ];
  return <div className="flex min-h-0 flex-1 gap-4">
    {cars.map((car) => {
      const temps = wheelTemps(car.values, analysis);
      const balance = car.live?.balance ?? null;
      const statuses = car.values ? resolveTireStatuses({ values: car.values }, analysis) : [];
      return <div key={car.side} data-basics-car={car.side} className="flex min-w-0 flex-1 flex-col">
        {car.label && <span className="shrink-0 text-center text-app-caption font-bold tracking-[0.06em]" style={{ color: car.color }}>{car.label}</span>}
        <span className="sr-only" data-basics-value="tire-summary">{summary(car.label, temps, balance)}</span>
        <svg aria-hidden viewBox="20 0 160 186" preserveAspectRatio="xMidYMid meet" className="min-h-24 w-full flex-1">
          <path d="M100 6l-6 9h12z" fill="var(--app-border-hover)" />
          <rect x="84" y="18" width="32" height="150" rx="14" fill="var(--app-surface)" stroke="var(--app-border-hover)" strokeWidth="1.5" />
          <path d="M90 62h20M88 122h24" stroke="var(--app-border-hover)" strokeWidth="1.5" />
          {TIRES.map((tire, wheel) => <g key={wheel}>
            <rect x={tire.x} y={tire.y} width="20" height="36" rx="5" fill={temps ? tireTempColor(temps[wheel]!, thresholds) : UNKNOWN_TIRE} />
            {isSliding(statuses[wheel]) && <rect x={tire.x - 4} y={tire.y - 4} width="28" height="44" rx="8" fill="none" stroke="var(--app-text)" strokeWidth="1.5" strokeDasharray="3 3" />}
            {temps && <text x={tire.left ? tire.x - 9 : tire.x + 29} y={tire.y + 24} textAnchor={tire.left ? "end" : "start"} fontSize="17" fontWeight="600" fill="var(--app-text)" style={{ fontVariantNumeric: "tabular-nums" }}>{Math.round(units.temp(temps[wheel]!))}°</text>}
          </g>)}
        </svg>
        <span className="shrink-0 truncate text-center font-semibold" data-basics-value="balance" style={balance ? { color: balanceColor(balance) } : undefined}>{balance ? names[balance] : EMPTY_VALUE}</span>
        <p className="shrink-0 text-center text-app-caption leading-4 text-app-text-muted" data-basics-value="balance-hint">{balance ? hints[balance] : ""}</p>
        {temps && <div aria-hidden className="relative mt-1 h-1.5 shrink-0">
          <div className="absolute inset-0 flex gap-0.5">
            {zones.map((zone) => <span key={zone.label} className="rounded-sm opacity-50" style={{ width: `${(zone.to - zone.from) / scaleSpan * 100}%`, background: tireTempColor((zone.from + zone.to) / 2, thresholds) }} />)}
          </div>
          {temps.map((temp, wheel) => <span key={wheel} className="absolute -inset-y-1 w-0.5 -translate-x-1/2 bg-app-text" style={{ left: at(temp) }} />)}
        </div>}
        {temps && <div aria-hidden className="flex shrink-0 justify-between pt-1.5 text-app-caption text-app-text-muted">
          {zones.map((zone) => <span key={zone.label} className="first-letter:uppercase">{zone.label}</span>)}
        </div>}
      </div>;
    })}
  </div>;
}

const FINDINGS: Record<CoachFindingKind, { color: string; icon: LucideIcon }> = {
  "brake-later": { color: "var(--ch-brake)", icon: Disc }, "brake-earlier": { color: "var(--ch-brake)", icon: Disc },
  "apex-faster": { color: "var(--ch-steer)", icon: TrendingUp }, "apex-slower": { color: "var(--ch-steer)", icon: TrendingDown },
  "throttle-sooner": { color: "var(--ch-throttle)", icon: Zap }, "throttle-later": { color: "var(--ch-throttle)", icon: Zap },
  "coast-less": { color: "var(--app-text-muted)", icon: Wind }, "coast-more": { color: "var(--app-text-muted)", icon: Wind },
};
/** Which lap is faster through the section and what it did differently, the largest advantage first, each with both laps' numbers. */
function Coach(props: Props) {
  const m = useMessages();
  const units = useUnits(props.pair.gameId);
  const { windows, index, a, b } = useCursor(props);
  const window = windows[index];
  const statsA = a.stats[index], statsB = b?.stats[index];
  const verdict = coachVerdict(statsA, statsB);
  const lap = verdict.faster === "b" ? "B" : "A";
  const metres = (value: number) => `${Math.round(value)} m`, seconds = (value: number) => `${value.toFixed(2)} s`;
  const speed = (value: number) => `${Math.round(units.speed(value))} ${units.speedLabel}`;
  const finding = (kind: CoachFindingKind, amount: number): { text: string; amount: string; a: string | null; b: string | null } => {
    const both = (read: (stats: NonNullable<typeof statsA>) => number | null | undefined, format: (value: number) => string) => {
      const valueA = statsA ? read(statsA) : null, valueB = statsB ? read(statsB) : null;
      return { amount: format(amount), a: valueA == null ? null : format(valueA), b: valueB == null ? null : format(valueB) };
    };
    switch (kind) {
      case "brake-later": return { text: m.spectate_coach_brake_later({ lap, distance: metres(amount) }), ...both((stats) => stats.braking?.point, metres) };
      case "brake-earlier": return { text: m.spectate_coach_brake_earlier({ lap, distance: metres(amount) }), ...both((stats) => stats.braking?.point, metres) };
      case "apex-faster": return { text: m.spectate_coach_apex_faster({ lap, speed: speed(amount) }), ...both((stats) => stats.apex?.speed, speed) };
      case "apex-slower": return { text: m.spectate_coach_apex_slower({ lap, speed: speed(amount) }), ...both((stats) => stats.apex?.speed, speed) };
      case "throttle-sooner": return { text: m.spectate_coach_throttle_sooner({ lap, time: seconds(amount) }), ...both((stats) => stats.throttle?.pickup, seconds) };
      case "throttle-later": return { text: m.spectate_coach_throttle_later({ lap, time: seconds(amount) }), ...both((stats) => stats.throttle?.pickup, seconds) };
      case "coast-less": return { text: m.spectate_coach_coast_less({ lap, time: seconds(amount) }), ...both((stats) => stats.coasting?.time, seconds) };
      case "coast-more": return { text: m.spectate_coach_coast_more({ lap, time: seconds(amount) }), ...both((stats) => stats.coasting?.time, seconds) };
    }
  };
  return <>
    <ScopeHeading scope={!window ? m.spectate_analytics_outside() : window.name || m.label_lap()} />
    {verdict.gap === null ? <p role="status" className="text-app-text-muted">{m.spectate_dock_no_data()}</p> : <>
      <p className="flex shrink-0 items-start gap-2.5 pb-2.5 text-xl font-semibold leading-tight tracking-tight" data-coach-headline={verdict.faster ?? "equal"}>
        {verdict.faster && <span aria-hidden className="mt-1.5 size-2.5 shrink-0 rounded-sm" style={{ background: LAP_COLORS[verdict.faster] }} />}
        <span>{verdict.faster ? m.spectate_coach_faster({ lap, time: verdict.gap.toFixed(3) + " s" }) : m.spectate_coach_equal()}</span>
      </p>
      <ul className="flex min-h-0 flex-1 flex-col">
        {verdict.findings.map(({ kind, amount }) => {
          const { color, icon: Icon } = FINDINGS[kind];
          const row = finding(kind, amount);
          return <li key={kind} data-coach-finding={kind} className="flex max-h-20 min-h-14 flex-1 items-center gap-3 border-t border-app-border/60">
            <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-md text-app-on-filled" style={{ background: color }}><Icon size={14} strokeWidth={2.5} /></span>
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2">{row.text}</span>
              <span className="block text-app-caption tabular-nums text-app-text-muted">
                <span style={{ color: LAP_COLORS.a }}>A</span> {row.a ?? EMPTY_VALUE} <span className="px-1">·</span> <span style={{ color: LAP_COLORS.b }}>B</span> {row.b ?? EMPTY_VALUE}
              </span>
            </span>
            <strong className="shrink-0 text-app-body font-semibold tabular-nums" style={verdict.faster ? { color: LAP_COLORS[verdict.faster] } : undefined}>{row.amount}</strong>
          </li>;
        })}
        {verdict.faster && verdict.findings.length === 0 && <li className="border-t border-app-border/60 pt-2.5 text-app-text-muted">{m.spectate_coach_no_difference()}</li>}
      </ul>
    </>}
  </>;
}

const deltaColor = (value: number | null) => value === null || value === 0 ? "var(--app-border-hover)" : value < 0 ? "var(--delta-gain)" : "var(--delta-loss)";
/** One bar per section in lap order: up and green where lap A gained, down and red where it lost, as tall as the gap. */
function GainLoss(props: Props) {
  const m = useMessages();
  const { windows, index, a, b } = useCursor(props);
  const sections = useMemo(() => !b ? [] : windows.flatMap((window, at) => {
    if (!Number.isFinite(window.start)) return [];
    const timeA = a.stats[at]?.time ?? null, timeB = b.stats[at]?.time ?? null;
    return [{ at, name: window.name || m.label_lap(), start: window.start, delta: timeA === null || timeB === null ? null : Math.round((timeA - timeB) * 1000) / 1000 }];
  }), [windows, a, b]);
  if (!sections.length) return <p role="status" className="text-app-text-muted">{m.spectate_dock_no_data()}</p>;
  const timed = sections.filter((section): section is typeof section & { delta: number } => section.delta !== null);
  const reach = Math.max(0.05, ...timed.map((section) => Math.abs(section.delta)));
  const gain = timed.reduce<typeof timed[number] | null>((best, section) => section.delta < 0 && (!best || section.delta < best.delta) ? section : best, null);
  const loss = timed.reduce<typeof timed[number] | null>((worst, section) => section.delta > 0 && (!worst || section.delta > worst.delta) ? section : worst, null);
  const current = sections.find((section) => section.at === index);
  const row = (id: string, label: string, section: { name: string; delta: number | null } | null | undefined) => <div data-gain-loss-row={id} className="flex min-h-6 items-baseline justify-between gap-2 border-t border-app-border/60 pt-1">
    <span className="shrink-0 text-app-text-secondary">{label}</span>
    <span className="flex min-w-0 items-baseline gap-2"><span className="truncate">{section?.name ?? EMPTY_VALUE}</span>
      <span className="shrink-0 font-semibold tabular-nums" style={{ color: section?.delta ? deltaColor(section.delta) : undefined }}>{section?.delta == null ? "" : formatSignedSeconds(section.delta)}</span></span>
  </div>;
  return <>
    <div className="flex shrink-0 flex-wrap justify-between gap-x-2 pb-1 text-app-caption tabular-nums text-app-text-muted">
      <span>A − B <span className="text-app-text-secondary">· {m.spectate_basics_gain_loss_hint()}</span></span><span>±{reach.toFixed(2)} s</span>
    </div>
    <div className="relative flex min-h-14 flex-1 gap-0.5" data-gain-loss-strip="">
      <span aria-hidden className="absolute inset-x-0 top-1/2 h-px bg-app-border" />
      {sections.map((section) => {
        const size = section.delta === null ? 0 : Math.max(section.delta === 0 ? 0 : 3, Math.abs(section.delta) / reach * 50);
        return <button key={section.at} type="button" data-gain-loss-section={section.at} title={section.name} aria-label={m.spectate_basics_section_label({ name: section.name, delta: formatSignedSeconds(section.delta) })} onClick={() => props.controller.seekDistance(section.start - a.origin)} className={`relative min-w-0 flex-1 cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-app-accent ${section.at === index ? "bg-app-surface-hover outline outline-1 outline-app-border-hover" : "hover:bg-app-surface-hover"}`}>
          <span aria-hidden className="absolute inset-x-px rounded-[2px]" style={{ height: `${size}%`, background: deltaColor(section.delta), opacity: section.at === index ? 1 : 0.6, ...(section.delta !== null && section.delta > 0 ? { top: "50%" } : { bottom: "50%" }) }} />
        </button>;
      })}
    </div>
    <div className="grid shrink-0 gap-1 pt-2.5">
      {row("current", m.spectate_analytics_this_section(), current)}
      {row("gain", m.spectate_gain_biggest(), gain)}
      {row("loss", m.spectate_loss_biggest(), loss)}
    </div>
  </>;
}

/** Energy each lap deployed in every section, in lap order, so deployment can be matched to the straights. */
function EnergySections(props: Props) {
  const m = useMessages();
  const { windows, index, a, b } = useCursor(props);
  const laps = b ? [{ side: "a", lap: a, color: LAP_COLORS.a }, { side: "b", lap: b, color: LAP_COLORS.b }] as const : [{ side: "a", lap: a, color: SINGLE_COLOR }] as const;
  const sections = windows.flatMap((window, at) => Number.isFinite(window.start)
    ? [{ at, name: window.name || m.label_lap(), start: window.start, deployed: laps.map(({ lap }) => lap.stats[at]?.ers?.deployed ?? null) }]
    : []);
  const reach = Math.max(0, ...sections.flatMap((section) => section.deployed.map((value) => value ?? 0)));
  if (reach <= 0) return <p role="status" className="text-app-text-muted">{m.spectate_dock_no_data()}</p>;
  const text = (value: number | null) => value === null ? EMPTY_VALUE : formatEnergy(value);
  const current = sections.find((section) => section.at === index);
  return <>
    <div className="flex shrink-0 justify-between gap-2 pb-1 text-app-caption tabular-nums text-app-text-muted"><span>{m.analyse_deployed()}</span><span>{formatEnergy(reach)}</span></div>
    <div className="flex min-h-14 flex-1 gap-0.5 border-b border-app-border" data-energy-strip="">
      {sections.map((section) => <button key={section.at} type="button" data-energy-section={section.at} title={section.name}
        aria-label={m.spectate_basics_section_label({ name: section.name, delta: section.deployed.map((value, lap) => `${b ? `${lap ? "B" : "A"} ` : ""}${text(value)}`).join(", ") })}
        onClick={() => props.controller.seekDistance(section.start - a.origin)}
        className={`flex min-w-0 flex-1 cursor-pointer items-end gap-px rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-app-accent ${section.at === index ? "bg-app-surface-hover outline outline-1 outline-app-border-hover" : "hover:bg-app-surface-hover"}`}>
        {section.deployed.map((value, lap) => <span key={lap} aria-hidden className="min-w-0 flex-1 rounded-t-[2px]" style={{ height: `${(value ?? 0) / reach * 100}%`, background: laps[lap]!.color, opacity: section.at === index ? 1 : 0.65 }} />)}
      </button>)}
    </div>
    <div className="flex min-h-8 shrink-0 items-baseline justify-between gap-2 pt-2.5">
      <span className="truncate text-app-text-secondary">{current?.name ?? m.spectate_analytics_outside()}</span>
      <span className="flex shrink-0 gap-3 font-semibold tabular-nums">{laps.map(({ side, color }, lap) => <span key={side} data-basics-value={`deployed-${side}`} style={{ color }}>{text(current?.deployed[lap] ?? null)}</span>)}</span>
    </div>
  </>;
}

const BASICS_COMPONENTS: Record<BasicsWidgetId, (props: Props) => ReactNode> = {
  pedals: Pedals, coach: Coach, "grip-gauge": GripGauge, "tire-picture": TirePicture, "gain-loss": GainLoss, "energy-sections": EnergySections,
};
/** Picture-first widgets for a quick read; each shows values the current-packet and section-stat widgets already compute. */
export function BasicsWidget({ widget, ...props }: Props & { widget: BasicsWidgetId }) {
  const Component = BASICS_COMPONENTS[widget];
  return <section data-dock-basics-widget={widget} className={WIDGET_ROOT}><Component {...props} /></section>;
}
