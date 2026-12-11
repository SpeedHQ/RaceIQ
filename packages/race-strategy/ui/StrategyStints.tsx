import { Link } from "@tanstack/react-router";
import { getGame } from "@raceiq/shared/games/registry";
import type { ReactNode, RefObject } from "react";
import { useRaceStrategyHost } from "./host";
import type { RaceStrategyMessages } from "../contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { MetricRate, StrategyLapMetric, StintSummary } from "@raceiq/shared/racing/live/strategy";
import { useStrategyLapMetrics, useStrategyStints } from "./stint-strategy";
import { compoundLabel, formatLapSeconds, useStrategyFormat } from "./strategy-format";
import { StintDumbbellChart, knownCompoundLabel, sampleLapsText, type StintContextLabels, type StintMetric, type ThermalPopulation } from "./StintDumbbellChart";
import { useCatalogLabels } from "./catalog-labels";

const wheels = ["FL", "FR", "RL", "RR"] as const;
type Statistics = { p50: number | null; p95: number | null };
function compatibleMetric(a: StintSummary, b: StintSummary, metric: "fuel" | number, piRequired: boolean) {
  if (a.gameId !== b.gameId || a.driverKey !== b.driverKey || a.carId !== b.carId || a.trackId !== b.trackId ||
    a.compatibility.setupKey !== b.compatibility.setupKey || piRequired && (a.pi == null || b.pi == null || a.pi !== b.pi)) return false;
  if (metric === "fuel") return a.fuelUnit === b.fuelUnit && a.compatibility.fuelSemanticVersion != null && a.compatibility.fuelSemanticVersion === b.compatibility.fuelSemanticVersion;
  return a.compounds[metric] === b.compounds[metric] && a.compatibility.tireSemanticVersions[metric] != null && a.compatibility.tireSemanticVersions[metric] === b.compatibility.tireSemanticVersions[metric];
}

function difference(a: MetricRate, b: MetricRate, compatible: boolean, m: RaceStrategyMessages) {
  if (!compatible) return m.strategy_not_comparable();
  if (a.value == null || b.value == null || a.unit !== b.unit) return m.strategy_missing_difference();
  const delta = b.value - a.value;
  const value = `${delta > 0 ? "+" : ""}${(a.unit === "L/lap" ? delta : delta * 100).toFixed(2)}`;
  return a.unit === "L/lap" ? m.strategy_rate_litres({ value }) : m.strategy_rate_points({ value });
}

type RateFormat = (rate: MetricRate) => string;
type FuelUsedFormat = (value: number | null, unit: StintSummary["fuelUnit"]) => string;
type ComparisonRow = { label: string; first: ReactNode; second: ReactNode; diff: string };
type LapMeasurement = StrategyLapMetric["fuel"] | StrategyLapMetric["tires"][number];

function hasColdData(stint: StintSummary) {
  return stint.coldRateStatistics?.p50 != null || stint.coldRateStatistics?.p95 != null ||
    stint.coldTireRateStatistics?.some((stats) => stats.p50 != null || stats.p95 != null) === true;
}

function hasStintEvidence(stint: StintSummary) {
  return stint.fuel.eligibleLaps + stint.tires.reduce((sum, rate) => sum + rate.eligibleLaps, 0) > 0 || hasColdData(stint);
}

function hasTireData(stint: StintSummary) {
  return stint.tires.some((rate) => rate.eligibleLaps > 0 || rate.value != null) || hasColdData(stint);
}

function wheelHeading(stint: StintSummary, index: number, m: RaceStrategyMessages) {
  return [wheels[index], knownCompoundLabel(stint.compounds[index] ?? null, m)].filter(Boolean).join(" · ");
}

function compoundVisible(compound: string | null, selectedCompound: string) {
  if (selectedCompound === "all") return true;
  return selectedCompound === "unknown" ? compound == null : compound === selectedCompound;
}

/** A focused lap stays focused only while the active filters still plot one of its measurements. */
function focusStillVisible(focused: StrategyLapMetric | undefined, population: ThermalPopulation, selectedCompound: string) {
  if (!focused) return false;
  const excludedThermal = population === "cold" ? focused.thermalState !== "cold" : focused.thermalState === "cold";
  const visible = [focused.fuel, ...focused.tires.filter((tire) => compoundVisible(tire.compound, selectedCompound))];
  return !excludedThermal && visible.some((measurement) => measurement.value != null && Number.isFinite(measurement.value));
}

function statsText(rate: MetricRate, stats: Statistics | undefined, m: RaceStrategyMessages, rateValue: RateFormat) {
  if (stats == null) return "—";
  const percentile = (value: number | null) => value == null ? "—" : rateValue({ ...rate, value });
  return `${m.strategy_percentile_p50()} ${percentile(stats.p50)} · ${m.strategy_percentile_p95()} ${percentile(stats.p95)}`;
}

function statsRate(rate: MetricRate, stats: Statistics | undefined): MetricRate {
  return { ...rate, value: stats?.p50 ?? null };
}

function rateReason(rate: MetricRate, stint: StintSummary, m: RaceStrategyMessages, rateValue: RateFormat) {
  return rate.value == null && stint.status !== "active" && rate.unavailableReason === "no-current-samples" ? m.strategy_reason_missing() : rateValue(rate);
}

function coverageText(coverage: StintSummary["fuelCoverage"], m: RaceStrategyMessages) {
  if (coverage === "complete") return m.strategy_coverage_complete();
  return coverage === "partial" ? m.strategy_coverage_partial() : m.strategy_coverage_unavailable();
}

function statusText(status: StintSummary["status"], m: RaceStrategyMessages) {
  if (status === "active") return m.strategy_status_active();
  return status === "completed" ? m.strategy_status_completed() : m.strategy_status_interrupted();
}

function confidenceText(confidence: StintSummary["boundary"]["confidence"], m: RaceStrategyMessages) {
  if (confidence === "observed") return m.strategy_confidence_observed();
  return confidence === "inferred" ? m.strategy_confidence_inferred() : m.strategy_confidence_unknown();
}

function thermalText(state: StrategyLapMetric["thermalState"], m: RaceStrategyMessages) {
  if (state === "cold") return m.strategy_population_cold();
  return state === "warm" ? m.strategy_population_hot() : m.strategy_unavailable();
}

function driverText(driverKey: string, m: RaceStrategyMessages) {
  if (driverKey === "local-player") return m.strategy_driver({ driver: m.strategy_local_player() });
  return m.strategy_driver({ driver: driverKey.startsWith("unidentified-source:") ? m.strategy_unidentified_driver() : driverKey });
}

function temperatureText(value: number | null, m: RaceStrategyMessages) {
  return value == null ? m.strategy_unknown() : m.strategy_temperature_c({ value });
}

function conditionsText(stint: StintSummary, m: RaceStrategyMessages, weatherText: (value: string | null | undefined) => string) {
  const { conditions } = stint.compatibility;
  return [weatherText(conditions.weather), temperatureText(conditions.airTemperatureC, m), temperatureText(conditions.trackTemperatureC, m)].join(" · ");
}

function compoundsText(stint: StintSummary, m: RaceStrategyMessages) {
  return stint.compounds.map((value, i) => `${wheels[i]} ${value ?? m.strategy_unknown()}`).join(" · ");
}

function lapSecondsText(seconds: number | null, m: RaceStrategyMessages) {
  return seconds == null ? m.strategy_unavailable() : formatLapSeconds(seconds);
}

function lapSecondsDiff(a: number | null, b: number | null, m: RaceStrategyMessages) {
  if (a == null || b == null) return m.strategy_missing_difference();
  return m.strategy_seconds_value({ value: `${b - a > 0 ? "+" : ""}${(b - a).toFixed(2)}` });
}

function piText(pi: number | null, m: RaceStrategyMessages) {
  return pi == null ? m.strategy_unknown() : String(pi);
}

function rateRows(a: StintSummary, b: StintSummary, piRequired: boolean, m: RaceStrategyMessages, rateValue: RateFormat): ComparisonRow[] {
  const row = (label: string, left: MetricRate, right: MetricRate, leftStats: Statistics | undefined, rightStats: Statistics | undefined, metric: "fuel" | number): ComparisonRow => ({
    label, first: statsText(left, leftStats, m, rateValue), second: statsText(right, rightStats, m, rateValue),
    diff: difference(statsRate(left, leftStats), statsRate(right, rightStats), compatibleMetric(a, b, metric, piRequired), m),
  });
  const rows = [
    row(m.strategy_fuel_rate(), a.fuel, b.fuel, a.rateStatistics?.fuel, b.rateStatistics?.fuel, "fuel"),
    ...a.tires.map((rate, i) => row(wheels[i]!, rate, b.tires[i]!, a.rateStatistics?.tires[i], b.rateStatistics?.tires[i], i)),
  ];
  if (!hasColdData(a) || !hasColdData(b)) return rows;
  return [...rows,
    row(m.strategy_cold_fuel(), a.fuel, b.fuel, a.coldRateStatistics, b.coldRateStatistics, "fuel"),
    ...a.tires.map((rate, i) => row(`${wheels[i]} · ${m.strategy_cold_wear()}`, rate, b.tires[i]!, a.coldTireRateStatistics?.[i], b.coldTireRateStatistics?.[i], i)),
  ];
}

function detailRows(a: StintSummary, b: StintSummary, piRequired: boolean, m: RaceStrategyMessages, fuelUsed: FuelUsedFormat, weatherText: (value: string | null | undefined) => string): ComparisonRow[] {
  const measured = (stint: StintSummary) => `${fuelUsed(stint.measuredFuelUsed, stint.fuelUnit)} · ${coverageText(stint.fuelCoverage, m)}`;
  const piMismatch = piRequired && (a.pi == null || b.pi == null || a.pi !== b.pi);
  const bothSetupsUnknown = a.compatibility.setupKey == null && b.compatibility.setupKey == null;
  return [
    { label: m.strategy_completed_laps({ count: "" }), first: String(a.completedLaps), second: String(b.completedLaps), diff: "—" },
    { label: m.strategy_fuel_coverage(), first: measured(a), second: measured(b), diff: "—" },
    { label: m.strategy_average_lap(), first: lapSecondsText(a.averageLapSeconds, m), second: lapSecondsText(b.averageLapSeconds, m), diff: lapSecondsDiff(a.averageLapSeconds, b.averageLapSeconds, m) },
    { label: m.strategy_setup(), first: a.compatibility.setupKey == null ? m.strategy_unknown() : m.strategy_setup_recorded(), second: b.compatibility.setupKey == null ? m.strategy_unknown() : m.strategy_setup_recorded(), diff: bothSetupsUnknown ? m.strategy_setup_uncertain() : "—" },
    { label: m.cars_pi(), first: piText(a.pi, m), second: piText(b.pi, m), diff: piMismatch ? m.strategy_not_comparable() : "—" },
    { label: m.strategy_compounds(), first: compoundsText(a, m), second: compoundsText(b, m), diff: "—" },
    { label: m.strategy_conditions(), first: conditionsText(a, m, weatherText), second: conditionsText(b, m, weatherText), diff: "—" },
  ];
}

function lapCountRows(a: StintSummary, b: StintSummary, m: RaceStrategyMessages): ComparisonRow[] {
  const counts: Array<[string, number, number]> = [
    [`${m.strategy_fuel_rate()} · ${m.strategy_eligible_laps({ count: "" })}`, a.fuel.eligibleLaps, b.fuel.eligibleLaps],
    ...wheels.map((wheel, index): [string, number, number] => [`${wheel} · ${m.strategy_eligible_laps({ count: "" })}`, a.tires[index]!.eligibleLaps, b.tires[index]!.eligibleLaps]),
    [m.strategy_pace_laps({ count: "" }), a.paceLaps, b.paceLaps],
  ];
  return counts.map(([label, left, right]) => ({ label, first: String(left), second: String(right), diff: "—" }));
}

function comparisonRows(a: StintSummary, b: StintSummary, piRequired: boolean, m: RaceStrategyMessages, rateValue: RateFormat, fuelUsed: FuelUsedFormat, weatherText: (value: string | null | undefined) => string): ComparisonRow[] {
  return [...rateRows(a, b, piRequired, m, rateValue), ...detailRows(a, b, piRequired, m, fuelUsed, weatherText), ...lapCountRows(a, b, m)];
}

function populationButtonClass(active: boolean) {
  return `min-h-10 rounded px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent ${active ? "bg-app-accent text-app-on-filled" : "text-app-text-muted hover:text-app-text"}`;
}

function PopulationToggle({ population, onChange, m }: { population: ThermalPopulation; onChange(population: ThermalPopulation): void; m: RaceStrategyMessages }) {
  return <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-b border-app-border/60 pb-3">
    <p className="max-w-prose text-xs text-app-text-muted">{m.strategy_cold_help()}</p>
    <div role="group" aria-label={m.strategy_population_label()} className="inline-flex shrink-0 rounded-md border border-app-border bg-app-surface p-0.5">
      <button type="button" aria-pressed={population === "hot"} onClick={() => onChange("hot")} className={populationButtonClass(population === "hot")}>{m.strategy_population_hot()}</button>
      <button type="button" aria-pressed={population === "cold"} onClick={() => onChange("cold")} className={populationButtonClass(population === "cold")}>{m.strategy_population_cold()}</button>
    </div>
  </div>;
}

function ChartControls({ showP50, showP95, compounds, selectedCompound, onP50, onP95, onCompound, m }: {
  showP50: boolean; showP95: boolean; compounds: (string | null)[]; selectedCompound: string;
  onP50(value: boolean): void; onP95(value: boolean): void; onCompound(value: string): void; m: RaceStrategyMessages;
}) {
  return <div role="group" aria-label={m.strategy_chart_heading()} className="flex flex-wrap items-center gap-3 text-xs text-app-text-muted">
    <label className="inline-flex min-h-10 items-center gap-2"><input type="checkbox" checked={showP50} onChange={(event) => onP50(event.target.checked)} />{m.strategy_percentile_p50()}</label>
    <label className="inline-flex min-h-10 items-center gap-2"><input type="checkbox" checked={showP95} onChange={(event) => onP95(event.target.checked)} />{m.strategy_percentile_p95()}</label>
    {compounds.length > 1 && <label className="inline-flex min-h-10 items-center gap-2">{m.strategy_compounds()}
      <select aria-label={m.strategy_compounds()} value={selectedCompound} onChange={(event) => onCompound(event.target.value)} className="min-h-10 rounded border border-app-border bg-app-surface px-2 text-app-text">
        <option value="all">{m.strategy_filter_all()}</option>
        {compounds.includes(null) && <option value="unknown">{m.strategy_unknown()}</option>}
        {compounds.filter((compound): compound is string => compound != null).sort().map((compound) => <option key={compound} value={compound}>{compoundLabel(compound, m)}</option>)}
      </select>
    </label>}
  </div>;
}

function FocusedLapReadout({ lap, m }: { lap: StrategyLapMetric; m: RaceStrategyMessages }) {
  const { strategyReasonText: reasonText, strategyRateText: rateValue } = useStrategyFormat();
  const readoutMetrics: Array<{ label: string; metric: StintMetric }> = [
    { label: m.strategy_fuel_rate(), metric: "fuel" },
    ...wheels.map((wheel, index) => ({ label: wheel, metric: index })),
  ];
  const valueText = (measurement: LapMeasurement) => measurement.value == null
    ? reasonText(measurement.unavailableReason)
    : rateValue({ value: measurement.value, unit: measurement.unit, eligibleLaps: 1, source: "current-stint", provisional: false, unavailableReason: null });
  return <div className="min-w-0 space-y-2 border-t border-app-border/60 pt-3">
    <h3 className="text-xs font-semibold text-app-text">{m.strategy_stint({ ordinal: lap.stintOrdinal })} · {m.strategy_lap_number({ lap: lap.lapNumber })} · {driverText(lap.driverKey, m)} · {m.strategy_population_label()}: {thermalText(lap.thermalState, m)}</h3>
    <div role="region" aria-label={m.strategy_chart_heading()} tabIndex={0} className="min-w-0 overflow-x-auto rounded border border-app-border">
      <table data-testid="stint-lap-readout" className="min-w-[38rem] w-full text-left text-xs tabular-nums">
        <caption className="sr-only">{m.strategy_chart_heading()}</caption>
        <thead><tr className="border-b border-app-border bg-app-surface-alt text-app-text-muted"><th scope="col" className="px-3 py-2">{m.strategy_metric()}</th><th scope="col" className="px-3 py-2">{m.strategy_value()}</th><th scope="col" className="px-3 py-2">{m.strategy_compounds()}</th></tr></thead>
        <tbody>{readoutMetrics.map(({ label, metric }) => {
          const measurement = metric === "fuel" ? lap.fuel : lap.tires[metric]!;
          return <tr key={label} className="border-b border-app-border/60 last:border-0"><th scope="row" className="px-3 py-2 font-medium">{label}</th><td className="px-3 py-2 font-mono">{valueText(measurement)}</td><td className="px-3 py-2">{metric === "fuel" ? "—" : lap.tires[metric]!.compound ?? m.strategy_unknown()}</td></tr>;
        })}</tbody>
      </table>
    </div>
  </div>;
}

function StintCharts({ stints, laps, population, selectedCompound, showP50, showP95, focusedLapId, onFocusLap }: {
  stints: StintSummary[]; laps: StrategyLapMetric[]; population: ThermalPopulation; selectedCompound: string; showP50: boolean; showP95: boolean; focusedLapId: number | null; onFocusLap(id: number | null): void;
}) {
  const { m } = useRaceStrategyHost();
  const noTireData = laps.every((lap) => lap.tires.every((tire) => tire.value == null));
  const gameId = stints[0]!.gameId;
  const catalog = useCatalogLabels(gameId);
  // Label functions are rebuilt each render; key the memo on the query data they read.
  const names = useMemo<StintContextLabels>(() => ({ game: getGame(gameId).displayName, car: catalog.carLabel, track: catalog.trackLabel }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gameId, catalog.sessions.data, catalog.trackCatalog.data, catalog.carCatalog.data]);
  const shared = { stints, laps, population, selectedCompound, showP50, showP95, focusedLapId, onFocusLap, names };
  return <div className="grid min-w-0 grid-cols-1 gap-5 xl:grid-flow-dense xl:grid-cols-2 xl:grid-rows-2">
    <div className="min-w-0 xl:row-span-2"><StintDumbbellChart {...shared} metric="fuel" /></div>
    {noTireData
      ? <p role="status" className="min-w-0 self-center text-center text-sm text-app-text-muted">{m.strategy_tire_wear_not_recorded()}</p>
      : <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 xl:col-start-2 xl:row-span-2">
        {wheels.map((wheel, index) => <div key={wheel} className="min-w-0"><StintDumbbellChart {...shared} metric={index} /></div>)}
      </div>}
  </div>;
}

function ComparisonTable({ gameId, a, b, rows, m }: { gameId: GameId; a: StintSummary; b: StintSummary; rows: ComparisonRow[]; m: RaceStrategyMessages }) {
  return <div className="space-y-2"><h3 className="font-semibold">{m.strategy_comparison_heading({ first: a.ordinal, second: b.ordinal })}</h3><table className="min-w-[40rem] w-full text-left"><thead><tr><th scope="col">{m.strategy_metric()}</th><th scope="col">{m.strategy_stint({ ordinal: a.ordinal })}</th><th scope="col">{m.strategy_stint({ ordinal: b.ordinal })}</th><th scope="col">{m.strategy_difference()}</th></tr></thead><tbody>{rows.map((row) => <tr key={row.label}><th scope="row">{row.label}</th><td>{row.first}</td><td>{row.second}</td><td>{row.diff}</td></tr>)}</tbody></table><p>{m.strategy_conditions()}</p><Link className="underline" to="/$gameid/sessions/$sessionId/analyse" params={{ gameid: getGame(gameId).routePrefix, sessionId: String(a.sessionId) }} search={true} hash={`stint-${encodeURIComponent(a.id)}`}>{m.strategy_evidence_link({ session: a.sessionId, stint: a.id })}</Link></div>;
}

function StintMetricRows({ stint, m }: { stint: StintSummary; m: RaceStrategyMessages }) {
  const { strategyRateText: rateValue } = useStrategyFormat();
  return <div className="mt-4 grid min-w-0 grid-cols-1 gap-3">
    <section className="min-w-0" title={rateReason(stint.fuel, stint, m, rateValue)}>
      <h4 className="text-xs font-semibold text-app-text-muted">{m.strategy_fuel_rate()} · {sampleLapsText(stint.fuel.eligibleLaps, m)}</h4>
      <p className="mt-1 break-words font-mono text-sm text-app-text">{statsText(stint.fuel, stint.rateStatistics?.fuel, m, rateValue)}</p>
    </section>
    {hasTireData(stint) && <section className="grid min-w-0 grid-cols-2 gap-3">
      {stint.tires.map((rate, index) => <div key={wheels[index]} className="min-w-0" title={rateReason(rate, stint, m, rateValue)}>
        <h4 className="text-xs font-semibold text-app-text-muted">{wheelHeading(stint, index, m)} · {sampleLapsText(rate.eligibleLaps, m)}</h4>
        <p className="mt-1 break-words font-mono text-sm text-app-text">{statsText(rate, stint.rateStatistics?.tires[index], m, rateValue)}</p>
      </div>)}
    </section>}
  </div>;
}

function StintAudit({ stint, showCold, m }: { stint: StintSummary; showCold: boolean; m: RaceStrategyMessages }) {
  const { strategyReasonText: reasonText, strategyRateText: rateValue, strategyFuelUsedText } = useStrategyFormat();
  return <div className="min-w-0 space-y-2 pt-3 break-words">
    {showCold && <><p>{m.strategy_cold_fuel()}: {statsText(stint.fuel, stint.coldRateStatistics, m, rateValue)} · {sampleLapsText(stint.coldLaps ?? 0, m)}</p>
      {stint.tires.map((rate, index) => <p key={wheels[index]}>{m.strategy_cold_wear()} · {wheelHeading(stint, index, m)}: {statsText(rate, stint.coldTireRateStatistics?.[index], m, rateValue)}</p>)}</>}
    <p>{m.strategy_fuel_rate()}: {rateReason(stint.fuel, stint, m, rateValue)} · {m.strategy_eligible_laps({ count: stint.fuel.eligibleLaps })}</p>
    {hasTireData(stint) && stint.tires.map((rate, index) => <p key={wheels[index]}>{wheelHeading(stint, index, m)} · {rateReason(rate, stint, m, rateValue)} · {m.strategy_eligible_laps({ count: rate.eligibleLaps })}</p>)}
    <p>{m.strategy_fuel_coverage()}: {stint.measuredFuelUsed == null ? "—" : strategyFuelUsedText(stint.measuredFuelUsed, stint.fuelUnit)} · {coverageText(stint.fuelCoverage, m)}</p>
    <p>{m.strategy_average_lap()}: {stint.averageLapSeconds == null ? "—" : formatLapSeconds(stint.averageLapSeconds)}</p>
    <p>{driverText(stint.driverKey, m)}</p>
    <p>{m.strategy_completed_laps({ count: stint.completedLaps })} · {m.strategy_pace_laps({ count: stint.paceLaps })}</p>
    <p>{confidenceText(stint.boundary.confidence, m)} · {reasonText(stint.boundary.reason)}</p>
    <p>{m.strategy_exclusions({ count: stint.exclusions.reduce((sum, item) => sum + item.count, 0) })}</p>
    {stint.exclusions.map((item) => <p key={item.reason}>{reasonText(item.reason)}: {item.count}</p>)}
  </div>;
}

function StintCard({ stint, selectable, checked, selectionFull, showCold, onSelect, onViewComparison, m }: {
  stint: StintSummary; selectable: boolean; checked: boolean; selectionFull: boolean; showCold: boolean;
  onSelect(checked: boolean): void; onViewComparison(): void; m: RaceStrategyMessages;
}) {
  const metricRows = <StintMetricRows stint={stint} m={m} />;
  const audit = <StintAudit stint={stint} showCold={showCold} m={m} />;
  const locked = !checked && selectionFull;
  const lapRange = stint.firstLapNumber == null ? "—" : `${stint.firstLapNumber}–${stint.lastLapNumber ?? "?"}`;
  return <article id={`stint-${stint.id}`} className="min-w-0 rounded-lg border border-app-border bg-app-surface/40 p-4">
  <header className="flex min-w-0 flex-wrap items-start justify-between gap-3">
    <div className="min-w-0">
      <h3 className="font-semibold text-app-text">{m.strategy_stint({ ordinal: stint.ordinal })}</h3>
      <p className="text-sm text-app-text-muted">{m.strategy_stint_lap_range({ range: lapRange })} · {statusText(stint.status, m)}</p>
    {selectable && <label className="flex items-center gap-2 text-sm text-app-text">
      <input type="checkbox" checked={checked} disabled={locked} aria-label={m.strategy_compare_stint({ ordinal: stint.ordinal })} aria-describedby={locked ? "stint-selection-limit" : undefined} onChange={(event) => onSelect(event.target.checked)} className="accent-app-accent focus-visible:outline-2 focus-visible:outline-app-accent" />
      {m.strategy_compare()}
    </label>}
    </div>
    {selectionFull && checked && <button type="button" className="text-sm underline focus-visible:outline-2 focus-visible:outline-app-accent" onClick={onViewComparison}>{m.strategy_view_comparison()}</button>}
  </header>
  {hasStintEvidence(stint) ? <>{metricRows}<details className="mt-4 border-t border-app-border/60 pt-3 text-sm text-app-text-muted">
    <summary className="cursor-pointer text-app-text focus-visible:outline-2 focus-visible:outline-app-accent">{m.strategy_stint_details()}</summary>{audit}
  </details></> : <details className="mt-4 border-t border-app-border/60 pt-3 text-sm text-app-text-muted">
    <summary className="cursor-pointer text-app-text focus-visible:outline-2 focus-visible:outline-app-accent">{m.strategy_stint_details()}</summary>{metricRows}{audit}
  </details>}
</article>;
}

function useComparisonFocus(selectedCount: number) {
  const comparisonRef = useRef<HTMLDivElement>(null);
  const previousSelectionCount = useRef(0);
  const focusComparison = () => {
    comparisonRef.current?.focus();
    comparisonRef.current?.scrollIntoView({ block: "nearest" });
  };
  useEffect(() => {
    if (selectedCount === 2 && previousSelectionCount.current < 2) focusComparison();
    previousSelectionCount.current = selectedCount;
  }, [selectedCount]);
  return { comparisonRef, focusComparison };
}

function RetryError({ onRetry, m }: { onRetry(): void; m: RaceStrategyMessages }) {
  return <div role="alert" className="text-status-danger">{m.common_error()}: {m.strategy_stints_error()} <button type="button" className="underline" onClick={onRetry}>{m.strategy_retry()}</button></div>;
}

function useStintFilters(gameId: GameId, sessionId: number, laps: StrategyLapMetric[]) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [population, setPopulation] = useState<ThermalPopulation>("hot");
  const [focusedLapId, setFocusedLapId] = useState<number | null>(null);
  const [selectedCompound, setSelectedCompound] = useState("all");
  const [showP50, setShowP50] = useState(true);
  const [showP95, setShowP95] = useState(true);
  useEffect(() => {
    setSelectedIds([]);
    setPopulation("hot");
    setFocusedLapId(null);
    setSelectedCompound("all");
    setShowP50(true);
    setShowP95(true);
  }, [gameId, sessionId]);
  const hasColdLaps = laps.some((lap) => lap.thermalState === "cold");
  const compounds = [...new Set(laps.flatMap((lap) => lap.tires.map((tire) => tire.compound)))];
  useEffect(() => {
    if (focusedLapId != null && !focusStillVisible(laps.find((lap) => lap.lapId === focusedLapId), population, selectedCompound)) setFocusedLapId(null);
    if (!compounds.includes(selectedCompound === "unknown" ? null : selectedCompound)) setSelectedCompound("all");
  }, [hasColdLaps, focusedLapId, laps, compounds, selectedCompound, population]);
  return {
    selectedIds, setSelectedIds, population, setPopulation, focusedLapId, setFocusedLapId,
    selectedCompound, setSelectedCompound, showP50, setShowP50, showP95, setShowP95, hasColdLaps, compounds,
  };
}

type StintFilters = {
  population: ThermalPopulation; setPopulation(value: ThermalPopulation): void; selectedCompound: string; setSelectedCompound(value: string): void;
  showP50: boolean; setShowP50(value: boolean): void; showP95: boolean; setShowP95(value: boolean): void; hasColdLaps: boolean; compounds: (string | null)[];
  setFocusedLapId(value: number | null): void;
};

function ChartBody({ stintsLoading, lapQuery, stints, laps, filters, focusedLapId, m }: {
  stintsLoading: boolean; lapQuery: { isError: boolean; isLoading: boolean; refetch(): unknown }; stints: StintSummary[]; laps: StrategyLapMetric[]; filters: StintFilters; focusedLapId: number | null; m: RaceStrategyMessages;
}) {
  if (lapQuery.isError) return <RetryError onRetry={() => void lapQuery.refetch()} m={m} />;
  if (stintsLoading || lapQuery.isLoading) return <p role="status">{m.common_loading()}</p>;
  return <StintCharts stints={stints} laps={laps} population={filters.population} selectedCompound={filters.selectedCompound} showP50={filters.showP50} showP95={filters.showP95} focusedLapId={focusedLapId} onFocusLap={filters.setFocusedLapId} />;
}

function StintChartPanel({ stintsLoading, lapQuery, stints, laps, filters, focusedLap, m }: {
  stintsLoading: boolean; lapQuery: { isError: boolean; isLoading: boolean; refetch(): unknown }; stints: StintSummary[]; laps: StrategyLapMetric[]; filters: StintFilters; focusedLap: StrategyLapMetric | undefined; m: RaceStrategyMessages;
}) {
  return <div data-testid="stint-summary-chart" role="region" aria-label={m.strategy_chart_label()} className="min-w-0 space-y-4 rounded-lg border border-app-border bg-app-surface/40 p-4">
    {filters.hasColdLaps && <PopulationToggle population={filters.population} onChange={filters.setPopulation} m={m} />}
    <ChartControls showP50={filters.showP50} showP95={filters.showP95} compounds={filters.compounds} selectedCompound={filters.selectedCompound} onP50={filters.setShowP50} onP95={filters.setShowP95} onCompound={filters.setSelectedCompound} m={m} />
    <ChartBody stintsLoading={stintsLoading} lapQuery={lapQuery} stints={stints} laps={laps} filters={filters} focusedLapId={focusedLap?.lapId ?? null} m={m} />
    {focusedLap ? <FocusedLapReadout lap={focusedLap} m={m} /> : <p role="status" className="border-t border-app-border/60 pt-3 text-xs text-app-text-muted">{m.strategy_lap_select_guidance()}</p>}
  </div>;
}

function ComparisonSection({ gameId, pair, comparisonRef, m }: { gameId: GameId; pair: [StintSummary, StintSummary]; comparisonRef: RefObject<HTMLDivElement | null>; m: RaceStrategyMessages }) {
  const { strategyRateText: rateValue, strategyFuelUsedText, weatherText } = useStrategyFormat();
  const rows = comparisonRows(pair[0], pair[1], gameId === "fm-2023", m, rateValue, strategyFuelUsedText, weatherText);
  return <>
    <p className="text-app-text-muted">{m.strategy_conditions()}</p>
    <p id="stint-selection-limit" className="text-app-text-muted">{m.strategy_remove_first()}</p>
    <div ref={comparisonRef} id="stint-comparison" data-testid="stint-comparison" role="region" aria-label={m.strategy_compare()} tabIndex={-1} aria-live="polite" className="overflow-x-auto rounded border border-app-border p-3 text-xs">
      <ComparisonTable gameId={gameId} a={pair[0]} b={pair[1]} rows={rows} m={m} />
    </div>
  </>;
}

function StintCards({ stints, selectedIds, selectionFull, showCold, onSelect, onViewComparison, m }: {
  stints: StintSummary[]; selectedIds: string[]; selectionFull: boolean; showCold: boolean; onSelect(id: string, checked: boolean): void; onViewComparison(): void; m: RaceStrategyMessages;
}) {
  return <div data-testid="stint-summary-cards" role="region" aria-label={m.strategy_stint_summary_label()} className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
    {[...stints].sort((a, b) => Number(hasStintEvidence(b)) - Number(hasStintEvidence(a))).map((stint) => <StintCard key={stint.id} stint={stint} selectable={stints.length > 1} checked={selectedIds.includes(stint.id)} selectionFull={selectionFull} showCold={showCold}
      onSelect={(checked) => onSelect(stint.id, checked)} onViewComparison={onViewComparison} m={m} />)}
  </div>;
}

function StintsStatus({ query, empty, m }: { query: { isLoading: boolean; isError: boolean; refetch(): unknown }; empty: boolean; m: RaceStrategyMessages }) {
  if (query.isLoading) return <p role="status">{m.common_loading()}</p>;
  if (query.isError) return <RetryError onRetry={() => void query.refetch()} m={m} />;
  return empty ? <p role="status" className="text-sm text-app-text-muted">{m.strategy_stints_empty()}</p> : null;
}

function CompareBar({ count, onView, m }: { count: number; onView(): void; m: RaceStrategyMessages }) {
  return <div className="flex items-center gap-3 text-sm text-app-text-muted"><span role="status">{m.strategy_compare_selected({ count })}</span>{count === 2 && <button type="button" className="underline focus-visible:outline-2 focus-visible:outline-app-accent" onClick={onView}>{m.strategy_view_comparison()}</button>}</div>;
}

export function StrategyStints({ gameId, sessionId }: { gameId: GameId; sessionId: number }) {
  const { m, supportsStrategy } = useRaceStrategyHost();
  const query = useStrategyStints(gameId, sessionId);
  const lapQuery = useStrategyLapMetrics(gameId, sessionId);
  const stints = query.data?.stints ?? [];
  const laps = lapQuery.data?.laps ?? [];
  const filters = useStintFilters(gameId, sessionId, laps);
  const { selectedIds, setSelectedIds } = filters;
  const focusedLap = laps.find((lap) => lap.lapId === filters.focusedLapId);
  const selected = stints.filter((stint) => selectedIds.includes(stint.id));
  const pair = selected.length === 2 ? selected as [StintSummary, StintSummary] : null;
  const setSelected = (id: string, checked: boolean) => setSelectedIds((ids) => checked ? [...ids, id] : ids.filter((item) => item !== id));
  const { comparisonRef, focusComparison } = useComparisonFocus(selected.length);
  return <section data-testid="stint-analysis" aria-labelledby="stint-analysis-title" className="border-t border-app-border p-4 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 id="stint-analysis-title" className="text-sm font-semibold text-app-text">{m.strategy_title()}</h2>
      {supportsStrategy && <Link className="rounded bg-app-accent px-3 py-2 text-sm text-app-on-filled focus-visible:outline-2 focus-visible:outline-app-accent" to="/$gameid/strategy" params={{ gameid: getGame(gameId).routePrefix }} search={{ sessionId }}>{m.race_plan_generate()}</Link>}
    </div>
    <StintsStatus query={query} empty={stints.length === 0} m={m} />
    {stints.length > 0 && <StintChartPanel stintsLoading={query.isLoading} lapQuery={lapQuery} stints={stints} laps={laps} filters={filters} focusedLap={focusedLap} m={m} />}
    {stints.length > 1 && <CompareBar count={selected.length} onView={focusComparison} m={m} />}
    {pair && <ComparisonSection gameId={gameId} pair={pair} comparisonRef={comparisonRef} m={m} />}
    {stints.length > 0 && <StintCards stints={stints} selectedIds={selectedIds} selectionFull={pair != null} showCold={stints.some(hasColdData)} onSelect={setSelected} onViewComparison={focusComparison} m={m} />}
  </section>;
}
