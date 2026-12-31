import type { ReactNode } from "react";
import { EMPTY_VALUE, formatSignedSeconds } from "@raceiq/shared/core/delta-format";
import { m } from "@raceiq/client-platform/messages";
import type { WindowStats } from "../spectate-analytics";
import type { AnalyticsWidget } from "./catalog";
import { rowValue, type Group, type Row } from "./analytics-groups";
import type { LiveRow } from "./live-rows";
import type { LiveReading } from "./readings";
import { LAP_COLORS } from "./charts";

const LAP_A = LAP_COLORS.a;
const LAP_B = LAP_COLORS.b;

/** One lap at the cursor: its stats up to the cursor, its whole-section stats, and its reading now. */
export interface LapStats { running: WindowStats | undefined; section: WindowStats | undefined; live: LiveReading | null }
/** Lap B is null for a single lap. */
export interface LapPair { a: LapStats; b: LapStats | null }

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

export function Subheading({ children }: { children: ReactNode }) {
  return <h4 className="shrink-0 pb-1 pt-2.5 text-app-caption font-semibold uppercase tracking-[0.08em] text-app-text-muted first:pt-0">{children}</h4>;
}

/** Fixed value columns, so the header, the live rows and every stat row line up; the label keeps the rest of the width. */
const columnsClass = (comparing: boolean) => `grid items-center gap-x-1.5 @[20rem]:gap-x-2.5 ${comparing ? "grid-cols-[minmax(0,1fr)_3.25rem_3.25rem_3.75rem] @[20rem]:grid-cols-[minmax(0,1fr)_4rem_4rem_4.25rem]" : "grid-cols-[minmax(0,1fr)_5.5rem]"}`;
const lineClass = (comparing: boolean) => `${columnsClass(comparing)} max-h-12 min-h-7 flex-1 border-t border-app-border/60`;
const statLineClass = (comparing: boolean) => `${lineClass(comparing)} group outline-none hover:max-h-none focus:max-h-none focus-visible:bg-app-border/20`;
const labelClass = (comparing: boolean) => comparing ? "min-w-0 break-words leading-tight @[20rem]:truncate" : "truncate";

export function ComparisonLegend() {
  return (
    <div data-analytics-legend className={`${columnsClass(true)} shrink-0 pb-1 text-app-caption font-semibold`}>
      <span />
      <span className="text-right" style={{ color: LAP_A }}>A</span>
      <span className="text-right" style={{ color: LAP_B }}>B</span>
      <span className="text-right font-normal text-app-text-muted">A − B</span>
    </div>
  );
}

function valueTone(text: ReactNode, strong: boolean) {
  if (text === null) return "text-app-text-muted";
  return strong ? "font-semibold" : "";
}
function ValueCell({ side, text, strong = false }: { side: "a" | "b" | "difference"; text: ReactNode; strong?: boolean }) {
  return <span data-analytics-value={side} className={`flex justify-end whitespace-nowrap tabular-nums ${valueTone(text, strong)}`}>{text ?? EMPTY_VALUE}</span>;
}

/** The whole-section value shows as the row's tooltip, as the tick on its bar, and as a line under the row while it is hovered or focused. */
function sectionTotal(row: Row, { a, b }: LapPair) {
  const values = [rowValue(a.section, row), ...(b ? [rowValue(b.section, row)] : [])];
  return m.spectate_analytics_section_total({ value: values.map((value) => value === null ? EMPTY_VALUE : row.format(value)).join(" / ") });
}
function StatValues({ row, laps, total }: { row: Row; laps: LapPair; total: string }) {
  const a = rowValue(laps.a.running, row), b = rowValue(laps.b?.running, row);
  return <>
    <ValueCell side="a" text={a === null ? null : row.format(a)} />
    {laps.b && <ValueCell side="b" text={b === null ? null : row.format(b)} />}
    {laps.b && <ValueCell side="difference" text={a === null || b === null || !row.difference ? null : row.difference(a - b)} strong />}
    <span data-analytics-total className="col-span-full hidden pb-1 text-app-caption text-app-text-muted group-hover:block group-focus:block">{total}</span>
  </>;
}

/** The phase or balance row the lap is in right now. */
function activeRow(widget: AnalyticsWidget, live: LiveReading | null | undefined) {
  if (widget === "phases") return live?.phase;
  return widget === "handling" ? live?.balance : undefined;
}
function StackedRow({ widget, row, color, laps }: { widget: AnalyticsWidget; row: Row; color: string | undefined; laps: LapPair }) {
  const comparing = laps.b !== null;
  const activeA = activeRow(widget, laps.a.live) === row.id;
  const activeB = activeRow(widget, laps.b?.live) === row.id;
  const total = sectionTotal(row, laps);
  return (
    <div data-analytics-row={row.id} tabIndex={0} title={total} data-phase-active={activeA && widget === "phases" ? "" : undefined} data-balance-active={activeA && widget === "handling" ? "" : undefined}
      className={`${statLineClass(comparing)} ${activeA || activeB ? "bg-app-border/30" : ""}`}>
      <span className="flex min-w-0 items-center gap-1.5 text-app-text-secondary">
        {comparing && (
          <span className="flex w-2 shrink-0 flex-col items-center text-app-caption font-semibold leading-none">
            <span data-lap-active="a" className={activeA ? "" : "invisible"} style={{ color: LAP_A }}>A</span>
            <span data-lap-active="b" className={activeB ? "" : "invisible"} style={{ color: LAP_B }}>B</span>
          </span>
        )}
        <span aria-hidden className="size-2 shrink-0 rounded-sm" style={{ background: color }} /><span className={labelClass(comparing)}>{row.label}</span>
      </span>
      <StatValues row={row} laps={laps} total={total} />
    </div>
  );
}
function StackedGroup({ widget, group, colors, scale, laps }: { widget: AnalyticsWidget; group: Group; colors: Record<string, string>; scale: number; laps: LapPair }) {
  const bars = laps.b
    ? [{ stats: laps.a.running, label: "A", color: LAP_A }, { stats: laps.b.running, label: "B", color: LAP_B }]
    : [{ stats: laps.a.running, label: "A", color: LAP_A }];
  return (
    <div data-analytics-group={group.id} className="contents">
      <div className="flex shrink-0 grow-[2] flex-col gap-1.5 border-t border-app-border/60 py-2">
        {bars.map((lap) => <StackBar key={lap.label} values={group.rows.map((row) => rowValue(lap.stats, row))} colors={group.rows.map((row) => colors[row.id]!)} scale={scale} lap={laps.b ? lap : undefined} />)}
      </div>
      {group.rows.map((row) => <StackedRow key={row.id} widget={widget} row={row} color={colors[row.id]} laps={laps} />)}
    </div>
  );
}

function BarRow({ row, max, laps }: { row: Row; max: number; laps: LapPair }) {
  const comparing = laps.b !== null;
  const total = sectionTotal(row, laps);
  return (
    <div data-analytics-row={row.id} tabIndex={0} title={total} className={statLineClass(comparing)}>
      <div className="grid min-w-0 gap-1">
        <span className={labelClass(comparing)}>{row.label}</span>
        <div className={`${comparing ? "hidden @[20rem]:grid" : "grid"} gap-[3px]`}>
          <Bar value={rowValue(laps.a.running, row)} max={max} color={LAP_A} centered={row.signed} marker={rowValue(laps.a.section, row)} />
          {laps.b && <Bar value={rowValue(laps.b.running, row)} max={max} color={LAP_B} centered={row.signed} marker={rowValue(laps.b.section, row)} />}
        </div>
      </div>
      <StatValues row={row} laps={laps} total={total} />
    </div>
  );
}

export function StatGroup({ widget, group, scales, laps }: { widget: AnalyticsWidget; group: Group; scales: ReadonlyMap<string, number>; laps: LapPair }) {
  if (group.colors) return <StackedGroup widget={widget} group={group} colors={group.colors} scale={scales.get(group.id) ?? 0} laps={laps} />;
  return (
    <div data-analytics-group={group.id} className="contents">
      {group.rows.map((row) => <BarRow key={row.id} row={row} max={scales.get(row.id) ?? 0} laps={laps} />)}
    </div>
  );
}

/** Four wheels per lap do not fit a value column: the laps stack at the row's end instead. */
function WideLiveRow({ row, a, b, comparing }: { row: LiveRow; a: ReactNode; b: ReactNode; comparing: boolean }) {
  return (
    <div data-live-row={row.id} className="flex min-h-7 flex-1 items-center justify-between gap-2 border-t border-app-border/60 py-1">
      <span className="shrink-0 text-app-text-secondary">{row.label}</span>
      <span className="grid justify-items-end gap-0.5 tabular-nums">
        <span data-analytics-value="a">{comparing && <span data-lap-letter className="mr-1 font-semibold" style={{ color: LAP_A }}>A</span>}{a ?? EMPTY_VALUE}</span>
        {comparing && <span data-analytics-value="b"><span data-lap-letter className="mr-1 font-semibold" style={{ color: LAP_B }}>B</span>{b ?? EMPTY_VALUE}</span>}
      </span>
    </div>
  );
}
export function LiveStatRow({ row, laps }: { row: LiveRow; laps: LapPair }) {
  const read = (live: LiveReading | null | undefined) => (live && row.read(live)) ?? null;
  const a = read(laps.a.live), b = read(laps.b?.live), comparing = laps.b !== null;
  if (row.wide) return <WideLiveRow row={row} a={a} b={b} comparing={comparing} />;
  return (
    <div data-live-row={row.id} className={lineClass(comparing)}>
      <span className="truncate text-app-text-secondary">{row.label}</span>
      <ValueCell side="a" text={a} strong />
      {comparing && <ValueCell side="b" text={b} strong />}
    </div>
  );
}

function movementColor(movement: number | null) {
  if (movement === null || movement === 0) return undefined;
  return movement < 0 ? "var(--delta-gain)" : "var(--delta-loss)";
}
/** Time lap A gained or lost on lap B in this section and over the last 100 m. */
export function DeltaGroup({ windowLabel, window, rate }: { windowLabel: string; window: number | null; rate: number | null }) {
  const rows = [["window", windowLabel, window], ["last-100", m.spectate_analytics_last_100(), rate]] as const;
  const max = Math.max(0.05, ...rows.map(([, , movement]) => Math.abs(movement ?? 0)));
  return (
    <div data-analytics-group="delta" className="contents">
      {rows.map(([id, label, movement], at) => {
        const color = movementColor(movement);
        return (
          <div key={id} data-analytics-row={id} className={`flex max-h-20 min-h-11 flex-1 flex-col justify-center gap-2 ${at ? "border-t border-app-border/60" : ""}`}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-app-text-secondary">{label}</span>
              <span data-analytics-value="movement" className={`tabular-nums font-semibold ${at ? "" : "text-app-heading"}`} style={{ color }}>{formatSignedSeconds(movement)}</span>
            </div>
            <Bar value={movement} max={max} color={color ?? "transparent"} centered />
          </div>
        );
      })}
    </div>
  );
}
