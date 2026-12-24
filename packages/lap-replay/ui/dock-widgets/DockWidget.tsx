import { useMemo, type ReactNode } from "react";
import { EMPTY_VALUE, formatSignedSeconds } from "@raceiq/shared/core/delta-format";
import { useMessages, useUnits } from "../host";
import { deltaRate, lapDistanceOrigin, windowIndexAt, type WindowStats } from "../spectate-analytics";
import type { ReplaySession, SpectateSegment, SpectateSnapshot } from "@raceiq/lap-replay-contracts";
import { analyticsWidgetTitles, type AnalyticsWidget } from "./catalog";
import { ScopeHeading, WIDGET_ROOT } from "./charts";
import { formatEnergy, liveReading, runningWindowStats, sharedReadings, sharedWindows, type LiveReading } from "./readings";

type Format = (value: number) => string;
/** `max` fixes the bar scale (shares); otherwise bars scale to the row's largest value across the lap. `signed` bars grow from the centre. */
type Row = { id: string; label: string; read: (stats: WindowStats) => number | null | undefined; format: Format; difference?: Format; max?: number; signed?: boolean };
/** Stacked groups draw their rows as segments of one bar per lap; `colors` maps row id to segment colour. */
type Group = { id: string; title: string; rows: Row[]; colors?: Record<string, string> };

const LAP_A = "var(--comparison-lap-a)";
const LAP_B = "var(--comparison-lap-b)";

// Sign follows the rounded text so values that round to zero read "0", never "+0" or "-0".
const signed = (rounded: number | string) => {
  const text = String(rounded);
  const number = Number.parseFloat(text);
  return number > 0 ? `+${text}` : number === 0 ? text.replace("-", "") : text;
};

const seconds: Format = (value) => `${value.toFixed(2)} s`;
const percent: Format = (value) => `${Math.round(value * 100)}%`;
const signedPercent: Format = (value) => `${signed(Math.round(value * 100))}%`;
const metres: Format = (value) => `${Math.round(value)} m`;
const count: Format = (value) => String(Math.round(value));
const signedCount: Format = (value) => `${signed(Math.round(value))}`;
const energyDifference: Format = (value) => signed(formatEnergy(value));

const finite = (stats: WindowStats | undefined, row: Row) => {
  const raw = stats ? row.read(stats) : null;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
};

function Bar({ value, max, color, centered, marker }: { value: number | null; max: number; color: string; centered?: boolean; marker?: number | null }) {
  const ratio = value === null || max <= 0 ? 0 : Math.min(1, Math.abs(value) / max);
  const width = centered ? ratio * 50 : ratio * 100;
  const left = centered ? (value !== null && value < 0 ? 50 - width : 50) : 0;
  const markerAt = marker === null || marker === undefined || max <= 0 ? null : centered ? 50 + Math.sign(marker) * Math.min(1, Math.abs(marker) / max) * 50 : Math.min(1, Math.abs(marker) / max) * 100;
  return (
    <div aria-hidden className="relative h-1.5 rounded-full bg-app-border/50">
      {centered && <span className="absolute -inset-y-0.5 left-1/2 w-px bg-app-text-muted/60" />}
      {width > 0 && <span className="absolute inset-y-0 rounded-full" style={{ left: `${left}%`, width: `${width}%`, background: color }} />}
      {markerAt !== null && <span aria-hidden className="absolute -inset-y-0.5 w-px -translate-x-1/2 bg-app-text/80" style={{ left: `${markerAt}%` }} />}
    </div>
  );
}

function StackBar({ values, colors, scale, lap }: { values: (number | null)[]; colors: string[]; scale: number; lap?: { label: string; color: string } }) {
  return (
    <div aria-hidden className="flex max-h-7 min-h-4 flex-1 items-stretch gap-2">
      {lap && <span className="w-2 self-center text-app-label font-semibold" style={{ color: lap.color }}>{lap.label}</span>}
      <div className="flex flex-1 gap-0.5">
        {values.map((value, index) => value !== null && value > 0 && scale > 0 && (
          <span key={index} className="rounded-sm" style={{ width: `${Math.min(100, value / scale * 100)}%`, background: colors[index] }} />
        ))}
      </div>
    </div>
  );
}

/** One widget (a single group, or the time delta) for its own dock panel. */
export function DockWidget({ pair, segments, snapshot, widget }: { pair: ReplaySession; segments: readonly SpectateSegment[]; snapshot: SpectateSnapshot; widget: AnalyticsWidget }) {
  const m = useMessages();
  const units = useUnits(pair.gameId);
  const windows = useMemo(() => sharedWindows(pair.a.trackLengthM ?? pair.comparison.traces?.distance.at(-1) ?? pair.a.distance, segments), [pair, segments]);
  const analyticsA = useMemo(() => sharedReadings(pair.a, windows, pair.gameId), [pair.a, windows, pair.gameId]);
  const analyticsB = useMemo(() => pair.b ? sharedReadings(pair.b, windows, pair.gameId) : null, [pair.b, windows, pair.gameId]);
  const originA = useMemo(() => lapDistanceOrigin(pair.a), [pair.a]);
  const cursor = snapshot.a?.distance ?? null;
  const index = windowIndexAt(windows, cursor === null ? null : cursor + originA);
  const window = windows[index];
  const statsA = analyticsA.stats[index];
  const statsB = analyticsB?.stats[index];
  const comparing = !!analyticsB;
  const docked = widget !== "delta";
  const originB = useMemo(() => pair.b ? lapDistanceOrigin(pair.b) : 0, [pair.b]);
  const cursorB = snapshot.b?.distance ?? cursor;
  const distanceA = cursor === null ? null : cursor + originA;
  const distanceB = cursorB === null ? null : cursorB + originB;
  const runA = docked ? runningWindowStats(analyticsA, index, distanceA) : undefined;
  const runB = docked && pair.b && analyticsB ? runningWindowStats(analyticsB, index, distanceB) : undefined;
  const liveA = docked ? liveReading(analyticsA, index, distanceA) : null;
  const liveB = docked && pair.b && analyticsB ? liveReading(analyticsB, index, distanceB) : null;
  const delta = pair.comparison.traces?.distance.length && pair.comparison.timeDelta
    ? { window: statsA?.time != null && statsB?.time != null ? statsA.time - statsB.time : null, rate: deltaRate(pair.comparison.traces.distance, pair.comparison.timeDelta, cursor) }
    : null;
  const scope = !window ? m.spectate_analytics_outside() : window.name || m.label_lap();

  const groups = useMemo((): Group[] => {
    const speed: Format = (value) => `${Math.round(units.speed(value))} ${units.speedLabel}`;
    const temperature: Format = (value) => `${Math.round(units.temp(value))} ${units.tempLabel}`;
    const temperatureDifference: Format = (value) => {
      const converted = units.temperatureUnit === "F" ? value * 9 / 5 : value;
      return `${signed(converted.toFixed(1))} ${units.tempLabel}`;
    };
    const titles = analyticsWidgetTitles(m);
    return [
      { id: "grip", title: titles.grip, rows: [
        { id: "peak-g", label: m.spectate_analytics_peak_g(), read: (s) => s.grip?.peakG, format: (value) => `${value.toFixed(2)} g`, difference: (value) => `${signed(value.toFixed(2))} g` },
        { id: "envelope", label: m.spectate_analytics_envelope(), read: (s) => s.grip?.usage, format: percent, difference: signedPercent, max: 1 },
      ] },
      { id: "braking", title: titles.braking, rows: [
        { id: "brake-point", label: m.spectate_analytics_brake_point(), read: (s) => s.braking?.point, format: metres, difference: (value) => `${signed(Math.round(value))} m` },
        { id: "peak-pressure", label: m.spectate_analytics_peak_pressure(), read: (s) => s.braking?.peak, format: percent, difference: signedPercent, max: 1 },
        { id: "release", label: m.spectate_analytics_release(), read: (s) => s.braking?.release, format: seconds, difference: formatSignedSeconds },
      ] },
      { id: "throttle", title: titles.throttle, rows: [
        { id: "full-throttle", label: m.spectate_analytics_full_throttle(), read: (s) => s.throttle?.pickup, format: seconds, difference: formatSignedSeconds },
        { id: "partial", label: m.spectate_analytics_partial(), read: (s) => s.throttle?.partial, format: percent, difference: signedPercent, max: 1 },
      ] },
      { id: "phases", title: titles.phases, colors: { entry: "var(--ch-brake)", mid: "var(--ch-steer)", exit: "var(--ch-throttle)" }, rows: [
        { id: "entry", label: m.spectate_analytics_entry(), read: (s) => s.phases?.entry, format: seconds, difference: formatSignedSeconds },
        { id: "mid", label: m.spectate_analytics_mid(), read: (s) => s.phases?.mid, format: seconds, difference: formatSignedSeconds },
        { id: "exit", label: m.spectate_analytics_exit(), read: (s) => s.phases?.exit, format: seconds, difference: formatSignedSeconds },
      ] },
      { id: "apex", title: titles.apex, rows: [
        { id: "min-speed", label: m.spectate_analytics_min_speed(), read: (s) => s.apex?.speed, format: speed, difference: (value) => `${signed(Math.round(units.speed(value)))} ${units.speedLabel}` },
        { id: "apex-position", label: m.spectate_analytics_position(), read: (s) => s.apex?.at, format: metres, difference: (value) => `${signed(Math.round(value))} m` },
      ] },
      { id: "coasting", title: titles.coasting, rows: [
        { id: "coast-time", label: m.label_time(), read: (s) => s.coasting?.time, format: seconds, difference: formatSignedSeconds },
        { id: "coast-distance", label: m.recap_distance(), read: (s) => s.coasting?.distance, format: metres, difference: (value) => `${signed(Math.round(value))} m` },
      ] },
      { id: "shifts", title: titles.shifts, rows: [
        { id: "upshifts", label: m.spectate_analytics_upshifts(), read: (s) => s.shifts?.count, format: count, difference: signedCount },
        { id: "shift-rpm", label: m.spectate_analytics_shift_rpm(), read: (s) => s.shifts?.meanFraction, format: percent, difference: signedPercent, max: 1 },
        { id: "early", label: m.spectate_analytics_early(), read: (s) => s.shifts?.early, format: count, difference: signedCount },
        { id: "limiter", label: m.spectate_analytics_limiter(), read: (s) => s.shifts?.limiter, format: count, difference: signedCount },
      ] },
      { id: "handling", title: titles.handling, colors: { understeer: "var(--balance-positive)", neutral: "var(--balance-neutral)", oversteer: "var(--balance-negative)" }, rows: [
        { id: "understeer", label: m.dynamics_state_understeer(), read: (s) => s.balance?.understeer, format: percent, difference: signedPercent },
        { id: "neutral", label: m.dynamics_state_neutral(), read: (s) => s.balance?.neutral, format: percent, difference: signedPercent },
        { id: "oversteer", label: m.dynamics_state_oversteer(), read: (s) => s.balance?.oversteer, format: percent, difference: signedPercent },
      ] },
      { id: "slip", title: titles.slip, rows: [
        { id: "lockups", label: m.spectate_analytics_lockups(), read: (s) => s.slip?.lockups, format: count, difference: signedCount },
        { id: "wheelspin", label: m.spectate_analytics_wheelspin(), read: (s) => s.slip?.wheelspin, format: count, difference: signedCount },
        { id: "brake-bias", label: m.accsetup_brake_bias(), read: (s) => s.slip?.brakeBias, format: (value) => `${value.toFixed(1)}%`, difference: (value) => `${signed(value.toFixed(1))}%`, max: 100 },
      ] },
      { id: "ers", title: titles.ers, rows: [
        { id: "deployed", label: m.analyse_deployed(), read: (s) => s.ers?.deployed, format: formatEnergy, difference: energyDifference },
        { id: "harvested", label: m.analyse_harvested(), read: (s) => s.ers?.harvested, format: formatEnergy, difference: energyDifference },
        { id: "store", label: m.spectate_analytics_store(), read: (s) => s.ers && s.ers.storeStart !== null && s.ers.storeEnd !== null ? s.ers.storeEnd - s.ers.storeStart : null, format: energyDifference, difference: energyDifference, signed: true },
      ] },
      { id: "tires", title: titles.tires, rows: [
        { id: "front-temp", label: m.tune_position_front(), read: (s) => s.tires?.front, format: temperature, difference: temperatureDifference },
        { id: "rear-temp", label: m.tune_position_rear(), read: (s) => s.tires?.rear, format: temperature, difference: temperatureDifference },
        { id: "front-spread", label: m.spectate_analytics_spread_front(), read: (s) => s.tires?.frontSpread, format: temperatureDifference, difference: temperatureDifference, signed: true },
        { id: "rear-spread", label: m.spectate_analytics_spread_rear(), read: (s) => s.tires?.rearSpread, format: temperatureDifference, difference: temperatureDifference, signed: true },
      ] },
    ];
  }, [m, units]);

  // Lap-wide maxima so a bar shows where this section sits against the rest of the lap, not just against the other lap.
  const scales = useMemo(() => {
    const all = analyticsB ? [...analyticsA.stats, ...analyticsB.stats] : analyticsA.stats;
    const result = new Map<string, number>();
    for (const group of groups) {
      if (group.colors) {
        result.set(group.id, Math.max(0, ...all.map((stats) => group.rows.reduce((sum, row) => sum + Math.max(0, finite(stats, row) ?? 0), 0))));
        continue;
      }
      for (const row of group.rows) result.set(row.id, row.max ?? Math.max(0, ...all.map((stats) => Math.abs(finite(stats, row) ?? 0))));
    }
    return result;
  }, [groups, analyticsA, analyticsB]);

  // A row is drawn whenever either lap recorded it anywhere, with "—" where the section has no value, so a docked widget keeps one height as the cursor moves between sections.
  const visible = useMemo(() => {
    const all = analyticsB ? [...analyticsA.stats, ...analyticsB.stats] : analyticsA.stats;
    return groups.filter((group) => group.id === widget)
      .map((group) => ({ ...group, rows: group.rows.filter((row) => all.some((stats) => finite(stats, row) !== null)) }))
      .filter((group) => group.rows.length > 0);
  }, [groups, widget, analyticsA, analyticsB]);
  const deltaVisible = widget === "delta";
  const shownA = docked ? runA : statsA, shownB = docked ? runB : statsB;
  const laps = comparing ? [{ stats: shownA, label: "A", color: LAP_A }, { stats: shownB, label: "B", color: LAP_B }] : [{ stats: shownA, label: "A", color: LAP_A }];
  const subheading = (title: string) => <h4 className="shrink-0 pb-1 pt-2.5 text-app-caption font-semibold uppercase tracking-[0.08em] text-app-text-muted first:pt-0">{title}</h4>;

  const live = ((): { id: string; label: string; read: (reading: LiveReading) => ReactNode; wide?: boolean }[] => {
    if (!docked) return [];
    const speed = (value: number) => `${Math.round(units.speed(value))} ${units.speedLabel}`;
    const temperature = (value: number) => `${Math.round(units.temp(value))} ${units.tempLabel}`;
    const yesNo = (value: boolean) => value ? m.common_yes() : m.common_no();
    const phases = { entry: m.spectate_analytics_entry(), mid: m.spectate_analytics_mid(), exit: m.spectate_analytics_exit() };
    const balances = { understeer: m.dynamics_state_understeer(), neutral: m.dynamics_state_neutral(), oversteer: m.dynamics_state_oversteer() };
    const ersModes = { deploy: m.spectate_live_deploying(), harvest: m.spectate_live_harvesting(), idle: m.spectate_live_idle() };
    const slipLabels = ["FL", "FR", "RL", "RR"];
    const map = <T,>(value: T | null, format: (value: T) => string) => value === null ? null : format(value);
    switch (widget) {
      case "grip": return [
        { id: "combined-g", label: m.spectate_live_combined_g(), read: (r) => map(r.combinedG, (v) => `${v.toFixed(2)} g`) },
        { id: "grip-used", label: m.spectate_live_grip_used(), read: (r) => map(r.gripUsage, percent) },
      ];
      case "braking": return [
        { id: "brake", label: m.chart_brake(), read: (r) => map(r.brake, percent) },
        { id: "to-brake-point", label: m.spectate_live_to_brake_point(), read: (r) => map(r.toBrakePoint, (v) => `${signed(Math.round(v))} m`) },
      ];
      case "throttle": return [{ id: "throttle", label: m.chart_throttle(), read: (r) => map(r.throttle, percent) }];
      case "phases": return [{ id: "phase", label: m.spectate_live_phase(), read: (r) => map(r.phase, (v) => phases[v]) }];
      case "apex": return [
        { id: "speed", label: m.label_speed(), read: (r) => map(r.speed, speed) },
        { id: "to-apex", label: m.spectate_live_to_apex(), read: (r) => map(r.toApex, (v) => `${signed(Math.round(v))} m`) },
      ];
      case "coasting": return [{ id: "coasting", label: m.spectate_live_coasting(), read: (r) => map(r.coasting, yesNo) }];
      case "shifts": return [
        { id: "gear", label: m.dataguide_gear(), read: (r) => map(r.gear, count) },
        { id: "rpm", label: m.spectate_live_rpm(), read: (r) => map(r.rpmFraction, percent) },
      ];
      case "handling": return [{ id: "balance", label: m.spectate_live_balance(), read: (r) => map(r.balance, (v) => balances[v]) }];
      case "slip": return [{ id: "slip", label: m.spectate_live_slip(), wide: true, read: (r) => r.slip === null ? null : (
        <span className="flex gap-1.5 whitespace-nowrap">{r.slip.map((value, wheel) => <span key={wheel}><span className="text-app-text-muted">{slipLabels[wheel]}</span> {value.toFixed(2)}</span>)}</span>
      ) }];
      case "ers": return [
        { id: "store", label: m.spectate_live_battery(), read: (r) => map(r.ersStore, formatEnergy) },
        { id: "mode", label: m.spectate_live_ers_mode(), read: (r) => map(r.ersMode, (v) => ersModes[v]) },
      ];
      case "tires": return [
        { id: "front", label: m.tune_position_front(), read: (r) => map(r.tireFront, temperature) },
        { id: "rear", label: m.tune_position_rear(), read: (r) => map(r.tireRear, temperature) },
      ];
      default: return [];
    }
  })();
  // The whole-section value shows as the row's tooltip, as the tick on its bar, and as a line under the row while it is hovered or focused.
  const totalText = (row: Row) => {
    if (!docked) return undefined;
    const a = finite(statsA, row), b = comparing ? finite(statsB, row) : null;
    return m.spectate_analytics_section_total({ value: [a, ...(comparing ? [b] : [])].map((value) => value === null ? EMPTY_VALUE : row.format(value)).join(" / ") });
  };
  // Fixed value columns, so the header, the live rows and every stat row line up; the label keeps the rest of the width.
  const columns = `grid items-center gap-x-1.5 @[20rem]:gap-x-2.5 ${comparing ? "grid-cols-[minmax(0,1fr)_3.25rem_3.25rem_3.75rem] @[20rem]:grid-cols-[minmax(0,1fr)_4rem_4rem_4.25rem]" : "grid-cols-[minmax(0,1fr)_5.5rem]"}`;
  const line = `${columns} max-h-12 min-h-7 flex-1 border-t border-app-border/60`;
  const statLine = `${line} group outline-none hover:max-h-none focus:max-h-none focus-visible:bg-app-border/20`;
  const rowAccess = (row: Row) => docked ? { tabIndex: 0, title: totalText(row) } : {};
  const totalLine = (row: Row) => docked && <span data-analytics-total className="col-span-full hidden pb-1 text-app-caption text-app-text-muted group-hover:block group-focus:block">{totalText(row)}</span>;
  const labelClass = comparing ? "min-w-0 break-words leading-tight @[20rem]:truncate" : "truncate";
  const cell = (side: "a" | "b" | "difference", text: ReactNode, strong = false) => (
    <span data-analytics-value={side} className={`flex justify-end whitespace-nowrap tabular-nums ${text === null ? "text-app-text-muted" : strong ? "font-semibold" : ""}`}>{text ?? EMPTY_VALUE}</span>
  );

  return (
    <section data-spectate-analytics data-analytics-widget={widget} data-analytics-window={window?.name ?? ""} aria-label={analyticsWidgetTitles(m)[widget]} className={WIDGET_ROOT}>
      <ScopeHeading scope={scope} />
      {comparing && docked && (
        <div data-analytics-legend className={`${columns} shrink-0 pb-1 text-app-caption font-semibold`}>
          <span />
          <span className="text-right" style={{ color: LAP_A }}>A</span>
          <span className="text-right" style={{ color: LAP_B }}>B</span>
          <span className="text-right font-normal text-app-text-muted">A − B</span>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col">
        {deltaVisible && delta && (
          <div data-analytics-group="delta" className="contents">
            {(() => {
              const rows = [["window", window?.name ? m.spectate_analytics_this_section() : m.label_lap(), delta.window], ["last-100", m.spectate_analytics_last_100(), delta.rate]] as const;
              const max = Math.max(0.05, ...rows.map(([, , movement]) => Math.abs(movement ?? 0)));
              return rows.map(([id, label, movement], at) => {
                const color = movement === null || movement === 0 ? undefined : movement < 0 ? "var(--delta-gain)" : "var(--delta-loss)";
                return (
                  <div key={id} data-analytics-row={id} className={`flex max-h-20 min-h-11 flex-1 flex-col justify-center gap-2 ${at ? "border-t border-app-border/60" : ""}`}>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-app-text-secondary">{label}</span>
                      <span data-analytics-value="movement" className={`tabular-nums font-semibold ${at ? "" : "text-app-heading"}`} style={{ color }}>{formatSignedSeconds(movement)}</span>
                    </div>
                    <Bar value={movement} max={max} color={color ?? "transparent"} centered />
                  </div>
                );
              });
            })()}
          </div>
        )}
        {docked && live.length > 0 && (
          <div data-analytics-live className="contents">
            {subheading(m.spectate_analytics_now())}
            {live.map((row) => {
              const a = (liveA && row.read(liveA)) ?? null, b = (liveB && row.read(liveB)) ?? null;
              // Four wheels per lap do not fit a value column: the laps stack at the row's end instead.
              if (row.wide) return (
                <div key={row.id} data-live-row={row.id} className="flex min-h-7 flex-1 items-center justify-between gap-2 border-t border-app-border/60 py-1">
                  <span className="shrink-0 text-app-text-secondary">{row.label}</span>
                  <span className="grid justify-items-end gap-0.5 tabular-nums">
                    <span data-analytics-value="a">{comparing && <span data-lap-letter className="mr-1 font-semibold" style={{ color: LAP_A }}>A</span>}{a ?? EMPTY_VALUE}</span>
                    {comparing && <span data-analytics-value="b"><span data-lap-letter className="mr-1 font-semibold" style={{ color: LAP_B }}>B</span>{b ?? EMPTY_VALUE}</span>}
                  </span>
                </div>
              );
              return (
                <div key={row.id} data-live-row={row.id} className={line}>
                  <span className="truncate text-app-text-secondary">{row.label}</span>
                  {cell("a", a, true)}
                  {comparing && cell("b", b, true)}
                </div>
              );
            })}
          </div>
        )}
        {docked && visible.length > 0 && subheading(m.spectate_analytics_so_far())}
        {visible.map((group) => {
          const colors = group.colors;
          if (colors) {
            const scale = scales.get(group.id) ?? 0;
            return (
              <div key={group.id} data-analytics-group={group.id} className="contents">
                <div className="flex shrink-0 grow-[2] flex-col gap-1.5 border-t border-app-border/60 py-2">
                  {laps.map((lap) => <StackBar key={lap.label} values={group.rows.map((row) => finite(lap.stats, row))} colors={group.rows.map((row) => colors[row.id]!)} scale={scale} lap={comparing ? lap : undefined} />)}
                </div>
                {group.rows.map((row) => {
                  const activeA = (widget === "phases" && liveA?.phase === row.id) || (widget === "handling" && liveA?.balance === row.id);
                  const activeB = comparing && ((widget === "phases" && liveB?.phase === row.id) || (widget === "handling" && liveB?.balance === row.id));
                  const active = activeA || activeB;
                  const a = finite(shownA, row), b = finite(shownB, row);
                  return (
                    <div key={row.id} data-analytics-row={row.id} {...rowAccess(row)} {...(widget === "phases" && activeA ? { "data-phase-active": "" } : {})} {...(widget === "handling" && activeA ? { "data-balance-active": "" } : {})}
                      className={`${statLine} ${active ? "bg-app-border/30" : ""}`}>
                      <span className="flex min-w-0 items-center gap-1.5 text-app-text-secondary">
                        {comparing && (
                          <span className="flex w-2 shrink-0 flex-col items-center text-app-caption font-semibold leading-none">
                            <span data-lap-active="a" className={activeA ? "" : "invisible"} style={{ color: LAP_A }}>A</span>
                            <span data-lap-active="b" className={activeB ? "" : "invisible"} style={{ color: LAP_B }}>B</span>
                          </span>
                        )}
                        <span aria-hidden className="size-2 shrink-0 rounded-sm" style={{ background: colors[row.id] }} /><span className={labelClass}>{row.label}</span>
                      </span>
                      {cell("a", a === null ? null : row.format(a))}
                      {comparing && cell("b", b === null ? null : row.format(b))}
                      {comparing && cell("difference", a === null || b === null || !row.difference ? null : row.difference(a - b), true)}
                      {totalLine(row)}
                    </div>
                  );
                })}
              </div>
            );
          }
          return (
            <div key={group.id} data-analytics-group={group.id} className="contents">
              {group.rows.map((row) => {
                const a = finite(shownA, row), b = finite(shownB, row);
                const max = scales.get(row.id) ?? 0;
                return (
                  <div key={row.id} data-analytics-row={row.id} {...rowAccess(row)} className={statLine}>
                    <div className="grid min-w-0 gap-1">
                      <span className={labelClass}>{row.label}</span>
                      <div className={`${comparing ? "hidden @[20rem]:grid" : "grid"} gap-[3px]`}>
                        <Bar value={a} max={max} color={LAP_A} centered={row.signed} marker={docked ? finite(statsA, row) : null} />
                        {comparing && <Bar value={b} max={max} color={LAP_B} centered={row.signed} marker={docked ? finite(statsB, row) : null} />}
                      </div>
                    </div>
                    {cell("a", a === null ? null : row.format(a))}
                    {comparing && cell("b", b === null ? null : row.format(b))}
                    {comparing && cell("difference", a === null || b === null || !row.difference ? null : row.difference(a - b), true)}
                    {totalLine(row)}
                  </div>
                );
              })}
            </div>
          );
        })}
        {!(deltaVisible && delta) && visible.length === 0 && live.length === 0 && <p role="status" className="pt-1 text-app-text-muted">{m.spectate_dock_no_data()}</p>}
      </div>
    </section>
  );
}
