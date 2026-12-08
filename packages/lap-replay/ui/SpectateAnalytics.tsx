import { useMemo } from "react";
import { useMessages, useUnits } from "./host";
import { analyticsWindows, buildLapAnalytics, deltaMovement, lapDistanceOrigin, windowIndexAt, type WindowStats } from "./spectate-analytics";
import type { ReplaySession, SpectateSegment, SpectateSnapshot } from "../contracts/spectate";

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
const signedSeconds: Format = (value) => `${signed(value.toFixed(3))} s`;
const percent: Format = (value) => `${Math.round(value * 100)}%`;
const signedPercent: Format = (value) => `${signed(Math.round(value * 100))}%`;
const metres: Format = (value) => `${Math.round(value)} m`;
const count: Format = (value) => String(Math.round(value));
const signedCount: Format = (value) => `${signed(Math.round(value))}`;
const kilojoules: Format = (value) => `${Math.round(value / 1000)} kJ`;

const finite = (stats: WindowStats | undefined, row: Row) => {
  const raw = stats ? row.read(stats) : null;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
};

function Bar({ value, max, color, centered }: { value: number | null; max: number; color: string; centered?: boolean }) {
  const ratio = value === null || max <= 0 ? 0 : Math.min(1, Math.abs(value) / max);
  const width = centered ? ratio * 50 : ratio * 100;
  const left = centered ? (value !== null && value < 0 ? 50 - width : 50) : 0;
  return (
    <div aria-hidden className="relative h-1.5 overflow-hidden rounded-full bg-app-border/40">
      {centered && <span className="absolute inset-y-0 left-1/2 w-px bg-app-text-muted/60" />}
      {width > 0 && <span className="absolute inset-y-0 rounded-full" style={{ left: `${left}%`, width: `${width}%`, background: color }} />}
    </div>
  );
}

function StackBar({ values, colors, scale, lap }: { values: (number | null)[]; colors: string[]; scale: number; lap?: { label: string; color: string } }) {
  return (
    <div aria-hidden className="flex items-center gap-1.5">
      {lap && <span className="w-2 text-app-detail font-semibold" style={{ color: lap.color }}>{lap.label}</span>}
      <div className="flex h-2.5 flex-1 gap-px overflow-hidden rounded-sm bg-app-border/40">
        {values.map((value, index) => value !== null && value > 0 && scale > 0 && (
          <span key={index} style={{ width: `${Math.min(100, value / scale * 100)}%`, background: colors[index] }} />
        ))}
      </div>
    </div>
  );
}

export function SpectateAnalytics({ pair, segments, snapshot }: { pair: ReplaySession; segments: readonly SpectateSegment[]; snapshot: SpectateSnapshot }) {
  const m = useMessages();
  const units = useUnits(pair.gameId);
  const windows = useMemo(() => analyticsWindows(pair.a.trackLengthM ?? pair.comparison.traces?.distance.at(-1) ?? pair.a.distance, segments), [pair, segments]);
  const analyticsA = useMemo(() => buildLapAnalytics(pair.a, windows, pair.gameId), [pair.a, windows, pair.gameId]);
  const analyticsB = useMemo(() => pair.b ? buildLapAnalytics(pair.b, windows, pair.gameId) : null, [pair.b, windows, pair.gameId]);
  const originA = useMemo(() => lapDistanceOrigin(pair.a), [pair.a]);
  const cursor = snapshot.a?.distance ?? null;
  const index = windowIndexAt(windows, cursor === null ? null : cursor + originA);
  const window = windows[index];
  const statsA = analyticsA.stats[index];
  const statsB = analyticsB?.stats[index];
  const comparing = !!analyticsB;
  const delta = pair.comparison.traces?.distance.length && pair.comparison.timeDelta
    ? deltaMovement(pair.comparison.traces.distance, pair.comparison.timeDelta, cursor, window, originA)
    : null;
  const scope = !window ? m.spectate_analytics_outside() : window.name || m.label_lap();

  const groups = useMemo((): Group[] => {
    const speed: Format = (value) => `${Math.round(units.speed(value))} ${units.speedLabel}`;
    const temperature: Format = (value) => `${Math.round(units.temp(value))} ${units.tempLabel}`;
    const temperatureDifference: Format = (value) => {
      const converted = units.temperatureUnit === "F" ? value * 9 / 5 : value;
      return `${signed(converted.toFixed(1))} ${units.tempLabel}`;
    };
    return [
      { id: "grip", title: m.live_grip(), rows: [
        { id: "peak-g", label: m.spectate_analytics_peak_g(), read: (s) => s.grip?.peakG, format: (value) => `${value.toFixed(2)} g`, difference: (value) => `${signed(value.toFixed(2))} g` },
        { id: "envelope", label: m.spectate_analytics_envelope(), read: (s) => s.grip?.usage, format: percent, difference: signedPercent, max: 1 },
      ] },
      { id: "braking", title: m.label_braking(), rows: [
        { id: "brake-point", label: m.spectate_analytics_brake_point(), read: (s) => s.braking?.point, format: metres, difference: (value) => `${signed(Math.round(value))} m` },
        { id: "peak-pressure", label: m.spectate_analytics_peak_pressure(), read: (s) => s.braking?.peak, format: percent, difference: signedPercent, max: 1 },
        { id: "release", label: m.spectate_analytics_release(), read: (s) => s.braking?.release, format: seconds, difference: signedSeconds },
      ] },
      { id: "throttle", title: m.chart_throttle(), rows: [
        { id: "full-throttle", label: m.spectate_analytics_full_throttle(), read: (s) => s.throttle?.pickup, format: seconds, difference: signedSeconds },
        { id: "partial", label: m.spectate_analytics_partial(), read: (s) => s.throttle?.partial, format: percent, difference: signedPercent, max: 1 },
      ] },
      { id: "phases", title: m.spectate_analytics_corner_phases(), colors: { entry: "var(--ch-brake)", mid: "var(--ch-steer)", exit: "var(--ch-throttle)" }, rows: [
        { id: "entry", label: m.spectate_analytics_entry(), read: (s) => s.phases?.entry, format: seconds, difference: signedSeconds },
        { id: "mid", label: m.spectate_analytics_mid(), read: (s) => s.phases?.mid, format: seconds, difference: signedSeconds },
        { id: "exit", label: m.spectate_analytics_exit(), read: (s) => s.phases?.exit, format: seconds, difference: signedSeconds },
      ] },
      { id: "apex", title: m.spectate_analytics_apex(), rows: [
        { id: "min-speed", label: m.spectate_analytics_min_speed(), read: (s) => s.apex?.speed, format: speed, difference: (value) => `${signed(Math.round(units.speed(value)))} ${units.speedLabel}` },
        { id: "apex-position", label: m.spectate_analytics_position(), read: (s) => s.apex?.at, format: metres, difference: (value) => `${signed(Math.round(value))} m` },
      ] },
      { id: "coasting", title: m.spectate_analytics_coasting(), rows: [
        { id: "coast-time", label: m.label_time(), read: (s) => s.coasting?.time, format: seconds, difference: signedSeconds },
        { id: "coast-distance", label: m.recap_distance(), read: (s) => s.coasting?.distance, format: metres, difference: (value) => `${signed(Math.round(value))} m` },
      ] },
      { id: "shifts", title: m.spectate_analytics_shifts(), rows: [
        { id: "upshifts", label: m.spectate_analytics_upshifts(), read: (s) => s.shifts?.count, format: count, difference: signedCount },
        { id: "shift-rpm", label: m.spectate_analytics_shift_rpm(), read: (s) => s.shifts?.meanFraction, format: percent, difference: signedPercent, max: 1 },
        { id: "early", label: m.spectate_analytics_early(), read: (s) => s.shifts?.early, format: count, difference: signedCount },
        { id: "limiter", label: m.spectate_analytics_limiter(), read: (s) => s.shifts?.limiter, format: count, difference: signedCount },
      ] },
      { id: "handling", title: m.label_handling(), colors: { understeer: "var(--balance-positive)", neutral: "var(--balance-neutral)", oversteer: "var(--balance-negative)" }, rows: [
        { id: "understeer", label: m.dynamics_state_understeer(), read: (s) => s.balance?.understeer, format: percent, difference: signedPercent },
        { id: "neutral", label: m.dynamics_state_neutral(), read: (s) => s.balance?.neutral, format: percent, difference: signedPercent },
        { id: "oversteer", label: m.dynamics_state_oversteer(), read: (s) => s.balance?.oversteer, format: percent, difference: signedPercent },
      ] },
      { id: "slip", title: m.spectate_analytics_slip(), rows: [
        { id: "lockups", label: m.spectate_analytics_lockups(), read: (s) => s.slip?.lockups, format: count, difference: signedCount },
        { id: "wheelspin", label: m.spectate_analytics_wheelspin(), read: (s) => s.slip?.wheelspin, format: count, difference: signedCount },
        { id: "brake-bias", label: m.accsetup_brake_bias(), read: (s) => s.slip?.brakeBias, format: (value) => `${value.toFixed(1)}%`, max: 100 },
      ] },
      { id: "ers", title: m.f1ers_label(), rows: [
        { id: "deployed", label: m.analyse_deployed(), read: (s) => s.ers?.deployed, format: kilojoules },
        { id: "harvested", label: m.analyse_harvested(), read: (s) => s.ers?.harvested, format: kilojoules },
        { id: "store", label: m.spectate_analytics_store(), read: (s) => s.ers && s.ers.storeStart !== null && s.ers.storeEnd !== null ? s.ers.storeEnd - s.ers.storeStart : null, format: (value) => `${signed(Math.round(value / 1000))} kJ`, signed: true },
      ] },
      { id: "tires", title: m.label_tires(), rows: [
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

  const visible = groups.filter((group) => group.rows.some((row) => finite(statsA, row) !== null || finite(statsB, row) !== null));
  const laps = comparing ? [{ stats: statsA, label: "A", color: LAP_A }, { stats: statsB, label: "B", color: LAP_B }] : [{ stats: statsA, label: "A", color: LAP_A }];
  const heading = (title: string) => <h4 className="px-3 pb-1 pt-2.5 text-app-label font-semibold">{title}</h4>;

  const values = (row: Row, a: number | null, b: number | null) => (
    <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
      <span data-analytics-value="a" style={comparing ? { color: LAP_A } : undefined}>{a === null ? "—" : row.format(a)}</span>
      {comparing && <span data-analytics-value="b" style={{ color: LAP_B }}>{b === null ? "—" : row.format(b)}</span>}
      {comparing && <span data-analytics-value="difference" className="text-app-text-muted">{a === null || b === null || !row.difference ? "" : row.difference(a - b)}</span>}
    </span>
  );

  return (
    <section data-spectate-analytics data-analytics-window={window?.name ?? ""} aria-label={m.spectate_analytics_title()} className="border-b border-app-border pb-2 text-app-detail">
      <h3 className="flex items-baseline justify-between gap-2 px-3 pt-2 text-app-label font-semibold">
        {m.spectate_analytics_title()}
        <span className="truncate text-app-detail font-normal text-app-text-muted">{scope}</span>
      </h3>
      {comparing && (
        <div data-analytics-legend className="flex items-center gap-3 px-3 pt-1 text-app-text-muted">
          <span className="flex items-center gap-1"><span className="size-2 rounded-full" style={{ background: LAP_A }} />A</span>
          <span className="flex items-center gap-1"><span className="size-2 rounded-full" style={{ background: LAP_B }} />B</span>
          <span className="ml-auto">A − B</span>
        </div>
      )}
      {delta && (
        <div data-analytics-group="delta">
          {heading(m.spectate_analytics_delta())}
          {(() => {
            const rows = [["last-100", m.spectate_analytics_last_100(), delta.rate], ["window", window?.name ? m.spectate_analytics_this_section() : m.label_lap(), delta.window]] as const;
            const max = Math.max(0.05, ...rows.map(([, , movement]) => Math.abs(movement ?? 0)));
            return rows.map(([id, label, movement]) => {
              const color = movement === null || movement === 0 ? undefined : movement < 0 ? "var(--delta-gain)" : "var(--delta-loss)";
              return (
                <div key={id} data-analytics-row={id} className="grid gap-1 px-3 py-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-app-text-muted">{label}</span>
                    <span data-analytics-value="movement" className="tabular-nums font-semibold" style={{ color }}>{movement === null ? "—" : signedSeconds(movement)}</span>
                  </div>
                  <Bar value={movement} max={max} color={color ?? "transparent"} centered />
                </div>
              );
            });
          })()}
        </div>
      )}
      {visible.map((group) => {
        const colors = group.colors;
        if (colors) {
          const scale = scales.get(group.id) ?? 0;
          return (
            <div key={group.id} data-analytics-group={group.id}>
              {heading(group.title)}
              <div className="grid gap-1 px-3">
                {laps.map((lap) => <StackBar key={lap.label} values={group.rows.map((row) => finite(lap.stats, row))} colors={group.rows.map((row) => colors[row.id]!)} scale={scale} lap={comparing ? lap : undefined} />)}
              </div>
              <div className={comparing ? "grid gap-1 px-3 pt-1.5" : "grid grid-cols-3 gap-2 px-3 pt-1.5"}>
                {group.rows.map((row) => (
                  <div key={row.id} data-analytics-row={row.id} className={comparing ? "flex min-w-0 items-baseline justify-between gap-2" : "grid min-w-0 gap-0.5"}>
                    <span className="flex items-center gap-1 truncate text-app-text-muted"><span aria-hidden className="size-2 shrink-0 rounded-sm" style={{ background: colors[row.id] }} />{row.label}</span>
                    {values(row, finite(statsA, row), finite(statsB, row))}
                  </div>
                ))}
              </div>
            </div>
          );
        }
        return (
          <div key={group.id} data-analytics-group={group.id}>
            {heading(group.title)}
            {group.rows.map((row) => {
              const a = finite(statsA, row), b = finite(statsB, row);
              const max = scales.get(row.id) ?? 0;
              return (
                <div key={row.id} data-analytics-row={row.id} className="grid gap-1 px-3 py-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-app-text-muted">{row.label}</span>
                    {values(row, a, b)}
                  </div>
                  <Bar value={a} max={max} color={LAP_A} centered={row.signed} />
                  {comparing && <Bar value={b} max={max} color={LAP_B} centered={row.signed} />}
                </div>
              );
            })}
          </div>
        );
      })}
    </section>
  );
}
