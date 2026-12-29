import { headlineMetricForVersionKind, type VersionKind } from "@raceiq/shared/racing/experiments/focus";
import type { VersionCornerSummary } from "@raceiq/shared/racing/experiments/summary";
import type { ReactNode } from "react";
import { cn } from "@raceiq/frontend-pure/class-names";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import type { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { CardTitle, ReviewCard } from "./ReviewCard";
import { CORNERS } from "./SectorRangeBreakdown";
import { changeBetween, changeColor, cornerFigure, signed, type VersionFigures } from "./version-figures";

export type ReviewMode = "version" | "comparison";
type Units = ReturnType<typeof useUnits>;

export interface ComparedVersion {
  label: string;
  figures: VersionFigures;
}

interface ReviewResultProps {
  mode: ReviewMode;
  onModeChange: (mode: ReviewMode) => void;
  kind: VersionKind;
  current: ComparedVersion;
  /** Null for a base version. */
  base: ComparedVersion | null;
  issueCount: number | undefined;
  units: Units;
}

const lapTime = (seconds: number | null) => (seconds == null ? m.analyse_unavailable() : formatLapTime(seconds));
const cell = (value: number | null, digits: number) => (value == null ? "—" : value.toFixed(digits));

function ModeSwitch({ mode, onModeChange, canCompare }: { mode: ReviewMode; onModeChange: (mode: ReviewMode) => void; canCompare: boolean }) {
  const options = [
    { value: "version", label: m.review_this_version(), disabled: false },
    { value: "comparison", label: m.review_before_and_after(), disabled: !canCompare },
  ] as const;
  return (
    <div role="group" aria-label={m.experiment_review()} className="flex w-fit max-w-full shrink-0 rounded-full bg-app-bg p-[3px]">
      {options.map(({ value, label, disabled }) => (
        <Button key={value} variant="app-ghost" disabled={disabled} title={disabled ? m.review_first_version() : undefined} aria-pressed={mode === value} onClick={() => onModeChange(value)}
          className="h-[30px] min-w-0 !rounded-full px-3 text-app-label font-medium text-app-text-secondary hover:text-app-text aria-pressed:bg-app-selected aria-pressed:text-app-text">
          {label}
        </Button>
      ))}
    </div>
  );
}

function Headline({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-app-detail text-app-text-muted">{label}</dt>
      <dd className="mt-2 text-[1.625rem] leading-none text-app-text"><DotNumber value={value} /></dd>
    </div>
  );
}

function VersionResult({ kind, current: { figures }, base }: Pick<ReviewResultProps, "kind" | "current" | "base">) {
  if (figures.lapCount === 0 && figures.bestS == null) return <p className="mt-3.5 text-app-subtext text-app-text-muted">{m.review_no_clean_laps()}</p>;
  const change = base && changeBetween(base.figures.averageS, figures.averageS, 2);
  const spread = <Headline key="spread" label={m.review_lap_time_spread()} value={figures.spreadS == null ? m.analyse_unavailable() : `${figures.spreadS.toFixed(3)} s`} />;
  const best = <Headline key="best" label={m.review_best_lap()} value={lapTime(figures.bestS)} />;
  return (
    <>
      <dl className="mt-3.5 grid grid-cols-2 gap-4">
        {headlineMetricForVersionKind(kind) === "consistency" ? [spread, best] : [best, <Headline key="average" label={m.tunes_average()} value={lapTime(figures.averageS)} />]}
      </dl>
      {base && change != null && (
        <p className="mt-3 flex flex-wrap items-baseline gap-x-2 text-app-subtext text-app-text-secondary">
          <b className="font-semibold tabular-nums" style={{ color: changeColor(change) }}>{signed(change, 2)} s</b>
          {m.review_average_per_lap_against({ version: base.label })}
        </p>
      )}
    </>
  );
}

function VersionStats({ figures, issueCount }: { figures: VersionFigures; issueCount: number | undefined }) {
  const { consistency, variationS, changePerLapS } = figures;
  const rows = [
    { label: m.review_consistency(), value: consistency == null ? null : `${consistency.toFixed(0)}%` },
    { label: m.review_lap_variation(), value: variationS == null ? null : `${variationS.toFixed(2)} s`, title: m.review_typical_lap_difference() },
    { label: m.review_degradation(), value: changePerLapS == null ? null : `${signed(changePerLapS, 2)} s` },
    { label: m.review_issues(), value: issueCount == null ? null : String(issueCount) },
  ];
  return (
    <ReviewCard label={m.review_consistency()} className="shrink-0">
      <dl className="grid grid-cols-1 gap-x-7 gap-y-2 text-app-subtext @lg/workspace:grid-cols-2">
        {rows.map(({ label, value, title }) => (
          <div key={label} title={title} className="flex min-w-0 items-baseline justify-between gap-3">
            <dt className="truncate text-app-text-muted">{label}</dt>
            <dd className="shrink-0 font-medium tabular-nums text-app-text">{value ?? m.analyse_unavailable()}</dd>
          </div>
        ))}
      </dl>
    </ReviewCard>
  );
}

interface Tile {
  label: string;
  value: number | null;
  base: number | null | undefined;
  digits: number;
  unit: string;
  worseWhenHigher?: boolean;
}

function TileNote({ tile, baseLabel }: { tile: Tile; baseLabel: string | undefined }) {
  if (baseLabel == null) return <>{m.review_first_version()}</>;
  const change = changeBetween(tile.base, tile.value, tile.digits);
  if (change == null) return null;
  if (change === 0) return <>{m.review_same_as({ version: baseLabel })}</>;
  return <span style={{ color: changeColor(change, tile.worseWhenHigher) }}>{m.review_change_against({ change: `${signed(change, tile.digits)} ${tile.unit}`, version: baseLabel })}</span>;
}

interface FigureTilesProps {
  current: ComparedVersion;
  /** Null for a base version. */
  base: ComparedVersion | null;
  units: Units;
  className?: string;
  /** Extra tiles after top speed. They show their own note instead of a comparison. */
  more?: { label: string; value: number | null; digits: number; unit: string; note?: string }[];
}

function carTiles({ current: { figures }, base, units }: FigureTilesProps): Tile[] {
  const before = base?.figures;
  const speed = (mps: number | null | undefined) => (mps == null ? null : units.speed(mps));
  return [
    { label: m.tunes_fuel_per_lap(), value: figures.fuel, base: before?.fuel, digits: 2, unit: "L" },
    { label: m.review_worst_tire_wear(), value: figures.worstWear, base: before?.worstWear, digits: 1, unit: "%" },
    { label: m.label_top_speed(), value: speed(figures.topSpeedMps), base: speed(before?.topSpeedMps), digits: 0, unit: units.speedLabel, worseWhenHigher: false },
  ];
}

interface CornerRow {
  name: string;
  unit: string;
  key: keyof VersionCornerSummary;
  digits: number;
  convert?: (value: number) => number;
}

const cornerRows = (units: Units): CornerRow[] => [
  { name: m.review_tire_wear(), unit: "%", key: "wearPerLap", digits: 1 },
  { name: m.review_core_temp(), unit: units.tempLabel, key: "coreTempC", digits: 0, convert: units.temp },
  { name: m.analyse_wheels_pressure(), unit: "psi", key: "pressurePsi", digits: 1 },
  { name: m.review_peak_brake_temp(), unit: units.tempLabel, key: "peakBrakeTempC", digits: 0, convert: units.temp },
];

function cornerValue(figures: VersionFigures, corner: (typeof CORNERS)[number], { key, convert }: CornerRow): number | null {
  const value = cornerFigure(figures, corner, key);
  return value == null || !convert ? value : convert(value);
}

function FigureTile({ label, value, digits, unit, children }: Pick<Tile, "label" | "value" | "digits" | "unit"> & { children: ReactNode }) {
  return (
    <div className="min-w-0 rounded-2xl bg-app-card-raised px-3 py-2.5">
      <dt className="truncate text-app-label text-app-text-muted" title={label}>{label}</dt>
      <dd className={`my-2 leading-none ${value == null ? "text-app-subtext text-app-text-muted" : "text-xl text-app-text"}`}>
        {value == null ? m.analyse_unavailable() : <DotNumber value={`${value.toFixed(digits)} ${unit}`} />}
      </dd>
      <dd className="min-h-[2lh] text-app-label leading-snug text-app-text-muted">{children}</dd>
    </div>
  );
}

/** Fuel, worst tire wear and top speed of a version, each against the version it was made from. */
export function FigureTiles(props: FigureTilesProps) {
  return (
    <dl className={cn("grid grid-cols-2 gap-2 @lg/workspace:grid-cols-3", props.className)}>
      {carTiles(props).map((tile) => <FigureTile key={tile.label} {...tile}><TileNote tile={tile} baseLabel={props.base?.label} /></FigureTile>)}
      {props.more?.map(({ note, ...tile }) => <FigureTile key={tile.label} {...tile}>{note}</FigureTile>)}
    </dl>
  );
}

/** Average wear, temperatures and pressure per tire. */
export function CornerAverages({ figures, units }: { figures: VersionFigures | null; units: Units }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-app-detail tabular-nums">
        <thead className="text-app-text-muted">
          <tr>
            <th scope="col" className="py-1 text-left font-normal">{m.review_average_per_lap()}</th>
            {CORNERS.map((corner) => <th key={corner} scope="col" className="px-1.5 py-1 text-right font-normal">{corner}</th>)}
          </tr>
        </thead>
        <tbody>
          {cornerRows(units).map((row) => (
            <tr key={row.key} className="border-t border-app-border">
              <th scope="row" className="py-1.5 text-left font-normal text-app-text-muted">{row.name}, {row.unit}</th>
              {CORNERS.map((corner) => <td key={corner} className="px-1.5 py-1.5 text-right text-app-text">{cell(figures && cornerValue(figures, corner, row), row.digits)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FuelAndTires({ current, base, units }: FigureTilesProps) {
  return (
    <ReviewCard label={m.review_fuel_and_tires()} className="@min-[1000px]/workspace:min-h-0 @min-[1000px]/workspace:flex-1 @min-[1000px]/workspace:overflow-y-auto">
      <CardTitle>{m.review_fuel_and_tires()}</CardTitle>
      <FigureTiles current={current} base={base} units={units} className="my-3" />
      <CornerAverages figures={current.figures} units={units} />
    </ReviewCard>
  );
}

interface ComparisonRow {
  label: string;
  before: string;
  after: string;
  change?: { value: number; digits: number; worseWhenHigher?: boolean };
}

function comparisonRows({ current: { figures: after }, base, units }: { current: ComparedVersion; base: ComparedVersion; units: Units }): ComparisonRow[] {
  const before = base.figures;
  const row = (label: string, a: number | null | undefined, b: number | null | undefined, digits: number, options: { lapTime?: boolean; judged?: boolean; worseWhenHigher?: boolean } = {}): ComparisonRow => {
    const text = (value: number | null | undefined) => (value == null ? "—" : options.lapTime ? formatLapTime(value) : value.toFixed(digits));
    const value = options.judged === false ? null : changeBetween(a, b, options.lapTime ? 2 : digits);
    return { label, before: text(a), after: text(b), change: value == null ? undefined : { value, digits: options.lapTime ? 2 : digits, worseWhenHigher: options.worseWhenHigher } };
  };
  const speed = (mps: number | null) => (mps == null ? null : units.speed(mps));
  const sectorCount = Math.max(before.sectorsS?.length ?? 0, after.sectorsS?.length ?? 0);
  return [
    row(m.review_best_lap(), before.bestS, after.bestS, 3, { lapTime: true }),
    ...Array.from({ length: sectorCount }, (_, index) => row(m.review_sector({ sector: index + 1 }), before.sectorsS?.[index], after.sectorsS?.[index], 3)),
    row(`${m.review_lap_variation()}, s`, before.variationS, after.variationS, 2),
    row(`${m.tunes_fuel_per_lap()}, L`, before.fuel, after.fuel, 2),
    row(`${m.review_worst_tire_wear()}, %`, before.worstWear, after.worstWear, 1),
    row(`${m.label_top_speed()}, ${units.speedLabel}`, speed(before.topSpeedMps), speed(after.topSpeedMps), 0, { worseWhenHigher: false }),
    ...cornerRows(units).slice(1).map((figure) => row(`${figure.name} FL, ${figure.unit}`, cornerValue(before, "FL", figure), cornerValue(after, "FL", figure), figure.digits, { judged: false })),
  ];
}

function ComparedAverage({ version, className }: { version: ComparedVersion; className: string }) {
  return (
    <div className={`grid min-w-0 content-start gap-2 ${className}`}>
      <span title={version.label} className="max-w-full truncate text-app-subtext text-app-text-secondary">{version.label}</span>
      <span className="text-2xl leading-none text-app-text"><DotNumber value={lapTime(version.figures.averageS)} /></span>
      <span className="text-app-label text-app-text-muted">{m.review_laps_averaged({ count: version.figures.lapCount })}</span>
    </div>
  );
}

function Comparison({ current, base, units }: { current: ComparedVersion; base: ComparedVersion; units: Units }) {
  const change = changeBetween(base.figures.averageS, current.figures.averageS, 2);
  return (
    <div className="mt-3.5 min-h-0 flex-1 overflow-y-auto [scrollbar-width:thin]">
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 pb-3">
        <ComparedAverage version={base} className="justify-items-start" />
        <span className="text-3xl leading-none" style={{ color: change == null ? undefined : changeColor(change) }}>{change != null && <DotNumber value={signed(change, 2)} />}</span>
        <ComparedAverage version={current} className="justify-items-end text-right" />
      </div>
      <table className="w-full table-fixed text-app-subtext tabular-nums">
        <thead className="sr-only">
          <tr><th scope="col">{base.label}</th><th scope="col" className="w-1/2">{m.review_average_per_lap()}</th><th scope="col">{current.label}</th></tr>
        </thead>
        <tbody>
          {comparisonRows({ current, base, units }).map((row) => (
            <tr key={row.label} className="border-t border-app-border">
              <td className="w-1/4 py-1.5 text-left text-app-text-muted">{row.before}</td>
              <th scope="row" className="px-1 py-1.5 text-center font-normal text-app-text-secondary">
                {row.label}
                {row.change && row.change.value !== 0 && <b className="ml-1.5 font-semibold" style={{ color: changeColor(row.change.value, row.change.worseWhenHigher) }}>{signed(row.change.value, row.change.digits)}</b>}
              </th>
              <td className="w-1/4 py-1.5 text-right text-app-text">{row.after}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The middle of the overview: what this version did, or how it differs from the version it was made from. */
export function ReviewResult({ mode, onModeChange, kind, current, base, issueCount, units }: ReviewResultProps) {
  const comparedBase = mode === "comparison" ? base : null;
  return (
    <>
      <ReviewCard label={comparedBase ? m.review_before_and_after() : m.review_this_version()} className={comparedBase ? "@min-[1000px]/workspace:min-h-0 @min-[1000px]/workspace:flex-1" : "shrink-0"}>
        <ModeSwitch mode={comparedBase ? "comparison" : "version"} onModeChange={onModeChange} canCompare={base != null} />
        {comparedBase ? <Comparison current={current} base={comparedBase} units={units} /> : <VersionResult kind={kind} current={current} base={base} />}
      </ReviewCard>
      {!comparedBase && (
        <>
          <VersionStats figures={current.figures} issueCount={issueCount} />
          <FuelAndTires current={current} base={base} units={units} />
        </>
      )}
    </>
  );
}
