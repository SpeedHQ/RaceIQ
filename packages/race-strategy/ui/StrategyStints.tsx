import { Link } from "@tanstack/react-router";
import { getGame } from "@raceiq/shared/games/registry";
import type { ReactNode, RefObject } from "react";
import { compoundLabel } from "@raceiq/client-platform/format/compound-label";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { NativeSelect } from "@raceiq/client-ui/native-select";
import { useSupportsStrategy } from "./strategy-support";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";
import { useEffect, useRef, useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { MetricRate, StrategyLapMetric, StintSummary } from "@raceiq/shared/racing/live/strategy";
import { useStrategyLapMetrics, useStrategyStints } from "./stint-strategy";
import { formatLapSeconds, useStrategyFormat } from "./strategy-format";
import { StintCharts, hasTireLapData, knownCompoundLabel, matchesCompound, sampleLapsText, wheels, type ThermalPopulation } from "./StintRateCharts";
import { Disclosure, checkboxClass } from "./Disclosure";

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent";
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

function hasFuelData(stints: StintSummary[], laps: StrategyLapMetric[]) {
  return laps.some((lap) => (lap.fuel.value ?? 0) > 0) ||
    stints.some((stint) => [stint.measuredFuelUsed, stint.fuel.value, stint.rateStatistics?.fuel.p50, stint.rateStatistics?.fuel.p95, stint.coldRateStatistics?.p50, stint.coldRateStatistics?.p95].some((value) => (value ?? 0) > 0));
}

function hasTireData(stint: StintSummary) {
  return stint.tires.some((rate) => rate.eligibleLaps > 0 || rate.value != null) || hasColdData(stint);
}

function wheelHeading(stint: StintSummary, index: number, m: RaceStrategyMessages) {
  return [wheels[index], knownCompoundLabel(stint.compounds[index] ?? null, m)].filter(Boolean).join(" · ");
}

/** A focused lap stays focused only while the active filters still plot one of its measurements. */
function focusStillVisible(focused: StrategyLapMetric | undefined, population: ThermalPopulation, selectedCompound: string) {
  if (!focused) return false;
  const excludedThermal = population === "cold" ? focused.thermalState !== "cold" : focused.thermalState === "cold";
  const visible = [focused.fuel, ...focused.tires.filter((tire) => matchesCompound(tire.compound, selectedCompound))];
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

/** Count messages double as row labels once their separator is dropped. */
function labelOnly(message: string) {
  return message.replace(/\s*[:：]\s*$/, "");
}

function piText(pi: number | null, m: RaceStrategyMessages) {
  return pi == null ? m.strategy_unknown() : String(pi);
}

function rateRows(a: StintSummary, b: StintSummary, hasFuel: boolean, piRequired: boolean, m: RaceStrategyMessages, rateValue: RateFormat): ComparisonRow[] {
  const row = (label: string, left: MetricRate, right: MetricRate, leftStats: Statistics | undefined, rightStats: Statistics | undefined, metric: "fuel" | number): ComparisonRow => ({
    label, first: statsText(left, leftStats, m, rateValue), second: statsText(right, rightStats, m, rateValue),
    diff: difference(statsRate(left, leftStats), statsRate(right, rightStats), compatibleMetric(a, b, metric, piRequired), m),
  });
  const rows = [
    ...(hasFuel ? [row(m.strategy_fuel_rate(), a.fuel, b.fuel, a.rateStatistics?.fuel, b.rateStatistics?.fuel, "fuel")] : []),
    ...a.tires.map((rate, i) => row(wheels[i]!, rate, b.tires[i]!, a.rateStatistics?.tires[i], b.rateStatistics?.tires[i], i)),
  ];
  if (!hasColdData(a) || !hasColdData(b)) return rows;
  return [...rows,
    ...(hasFuel ? [row(m.strategy_cold_fuel(), a.fuel, b.fuel, a.coldRateStatistics, b.coldRateStatistics, "fuel")] : []),
    ...a.tires.map((rate, i) => row(`${wheels[i]} · ${m.strategy_cold_wear()}`, rate, b.tires[i]!, a.coldTireRateStatistics?.[i], b.coldTireRateStatistics?.[i], i)),
  ];
}

function detailRows(a: StintSummary, b: StintSummary, hasFuel: boolean, piRequired: boolean, m: RaceStrategyMessages, fuelUsed: FuelUsedFormat, weatherText: (value: string | null | undefined) => string): ComparisonRow[] {
  const measured = (stint: StintSummary) => `${fuelUsed(stint.measuredFuelUsed, stint.fuelUnit)} · ${coverageText(stint.fuelCoverage, m)}`;
  const piMismatch = piRequired && (a.pi == null || b.pi == null || a.pi !== b.pi);
  const bothSetupsUnknown = a.compatibility.setupKey == null && b.compatibility.setupKey == null;
  return [
    { label: labelOnly(m.strategy_completed_laps({ count: "" })), first: String(a.completedLaps), second: String(b.completedLaps), diff: "—" },
    ...(hasFuel ? [{ label: m.strategy_fuel_coverage(), first: measured(a), second: measured(b), diff: "—" }] : []),
    { label: m.strategy_average_lap(), first: lapSecondsText(a.averageLapSeconds, m), second: lapSecondsText(b.averageLapSeconds, m), diff: lapSecondsDiff(a.averageLapSeconds, b.averageLapSeconds, m) },
    { label: m.strategy_setup(), first: a.compatibility.setupKey == null ? m.strategy_unknown() : m.strategy_setup_recorded(), second: b.compatibility.setupKey == null ? m.strategy_unknown() : m.strategy_setup_recorded(), diff: bothSetupsUnknown ? m.strategy_setup_uncertain() : "—" },
    { label: m.cars_pi(), first: piText(a.pi, m), second: piText(b.pi, m), diff: piMismatch ? m.strategy_not_comparable() : "—" },
    { label: m.strategy_compounds(), first: compoundsText(a, m), second: compoundsText(b, m), diff: "—" },
    { label: m.strategy_conditions(), first: conditionsText(a, m, weatherText), second: conditionsText(b, m, weatherText), diff: "—" },
  ];
}

function lapCountRows(a: StintSummary, b: StintSummary, hasFuel: boolean, m: RaceStrategyMessages): ComparisonRow[] {
  const counts: Array<[string, number, number]> = [
    ...(hasFuel ? [[`${m.strategy_fuel_rate()} · ${labelOnly(m.strategy_eligible_laps({ count: "" }))}`, a.fuel.eligibleLaps, b.fuel.eligibleLaps] satisfies [string, number, number]] : []),
    ...wheels.map((wheel, index): [string, number, number] => [`${wheel} · ${labelOnly(m.strategy_eligible_laps({ count: "" }))}`, a.tires[index]!.eligibleLaps, b.tires[index]!.eligibleLaps]),
    [labelOnly(m.strategy_pace_laps({ count: "" })), a.paceLaps, b.paceLaps],
  ];
  return counts.map(([label, left, right]) => ({ label, first: String(left), second: String(right), diff: "—" }));
}

function comparisonRows(a: StintSummary, b: StintSummary, hasFuel: boolean, piRequired: boolean, m: RaceStrategyMessages, rateValue: RateFormat, fuelUsed: FuelUsedFormat, weatherText: (value: string | null | undefined) => string): ComparisonRow[] {
  return [...rateRows(a, b, hasFuel, piRequired, m, rateValue), ...detailRows(a, b, hasFuel, piRequired, m, fuelUsed, weatherText), ...lapCountRows(a, b, hasFuel, m)];
}

function PopulationToggle({ population, onChange, m }: { population: ThermalPopulation; onChange(population: ThermalPopulation): void; m: RaceStrategyMessages }) {
  const options: Array<[ThermalPopulation, string]> = [["hot", m.strategy_population_hot()], ["cold", m.strategy_population_cold()]];
  return <div role="group" aria-label={m.strategy_population_label()} className="inline-flex shrink-0 rounded-md border border-app-border p-0.5">
    {options.map(([value, label]) => <button key={value} type="button" aria-pressed={population === value} onClick={() => onChange(value)}
      className={`min-h-7 rounded px-2.5 text-app-label transition-colors ${focusRing} ${population === value ? "bg-app-accent/10 text-app-accent" : "text-app-text-muted hover:text-app-text"}`}>{label}</button>)}
  </div>;
}

function PercentileToggle({ label, checked, dashed, onChange }: { label: string; checked: boolean; dashed: boolean; onChange(value: boolean): void }) {
  return <label className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 text-app-label text-app-text">
    <input type="checkbox" className={checkboxClass} checked={checked} onChange={(event) => onChange(event.target.checked)} />
    {label}
    <span aria-hidden="true" className={`w-4 border-t-2 ${dashed ? "border-dashed border-app-text-muted" : "border-app-text/70"}`} />
  </label>;
}

function ChartControls({ showPercentiles, filters, m }: { showPercentiles: boolean; filters: StintFilters; m: RaceStrategyMessages }) {
  const { compounds, hasColdLaps } = filters;
  if (!showPercentiles && !hasColdLaps && compounds.length <= 1) return null;
  return <div className="flex min-h-10 flex-wrap items-center gap-x-4 gap-y-1 border-b border-app-border px-3 py-1">
    {hasColdLaps && <PopulationToggle population={filters.population} onChange={filters.setPopulation} m={m} />}
    {showPercentiles && <>
      <PercentileToggle label={m.strategy_percentile_p50()} checked={filters.showP50} dashed={false} onChange={filters.setShowP50} />
      <PercentileToggle label={m.strategy_percentile_p95()} checked={filters.showP95} dashed onChange={filters.setShowP95} />
    </>}
    {compounds.length > 1 && <label className="inline-flex min-h-8 items-center gap-2 text-app-label text-app-text-muted">{m.strategy_compounds()}
      <NativeSelect aria-label={m.strategy_compounds()} value={filters.selectedCompound} onChange={(event) => filters.setSelectedCompound(event.target.value)} className="w-auto">
        <option value="all">{m.strategy_filter_all()}</option>
        {compounds.includes(null) && <option value="unknown">{m.strategy_unknown()}</option>}
        {compounds.filter((compound): compound is string => compound != null).sort().map((compound) => <option key={compound} value={compound}>{compoundLabel(compound, m)}</option>)}
      </NativeSelect>
    </label>}
    {hasColdLaps && <p className="min-w-0 text-app-compact text-app-text-muted @4xl/stints:ml-auto">{m.strategy_cold_help()}</p>}
  </div>;
}

function FocusedLapReadout({ lap, hasFuel, m }: { lap: StrategyLapMetric; hasFuel: boolean; m: RaceStrategyMessages }) {
  const { strategyReasonText: reasonText, strategyRateText: rateValue } = useStrategyFormat();
  const metrics: Array<{ label: string; measurement: LapMeasurement; compound: string | null }> = [
    ...(hasFuel ? [{ label: m.strategy_fuel_rate(), measurement: lap.fuel, compound: null }] : []),
    ...wheels.map((wheel, index) => ({ label: wheel, measurement: lap.tires[index]!, compound: compoundLabel(lap.tires[index]!.compound, m) })),
  ];
  const valueText = (measurement: LapMeasurement) => measurement.value == null
    ? reasonText(measurement.unavailableReason)
    : rateValue({ value: measurement.value, unit: measurement.unit, eligibleLaps: 1, source: "current-stint", provisional: false, unavailableReason: null });
  return <div className="flex w-full min-w-0 flex-col gap-2 @3xl/stints:flex-row @3xl/stints:items-center @3xl/stints:gap-6">
    <h3 className="shrink-0 text-app-label font-semibold text-app-text @3xl/stints:w-60">{m.strategy_stint({ ordinal: lap.stintOrdinal })} · {m.strategy_lap_number({ lap: lap.lapNumber })}
      {" "}<span className="block text-app-compact font-normal text-app-text-muted">{driverText(lap.driverKey, m)} · {m.strategy_population_label()}: {thermalText(lap.thermalState, m)}</span>
    </h3>
    <div role="region" aria-label={m.strategy_chart_heading()} tabIndex={0} className={`min-w-0 flex-1 overflow-x-auto rounded ${focusRing}`}>
      <table data-testid="stint-lap-readout" className="w-full min-w-[32rem] table-fixed text-left tabular-nums">
        <caption className="sr-only">{m.strategy_chart_heading()}</caption>
        <thead><tr>{metrics.map(({ label }) => <th key={label} scope="col" className="pr-3 text-app-compact font-normal text-app-text-muted">{label}</th>)}</tr></thead>
        <tbody><tr className="align-top">{metrics.map(({ label, measurement, compound }) => <td key={label} className="pr-3">
          <span className={measurement.value == null ? "text-app-compact text-app-text-muted" : "font-mono text-app-detail text-app-text"}>{valueText(measurement)}</span>
          {compound && <>{" "}<span className="block text-app-compact text-app-text-muted">{compound}</span></>}
        </td>)}</tr></tbody>
      </table>
    </div>
  </div>;
}

function ComparisonTable({ gameId, a, b, rows, m }: { gameId: GameId; a: StintSummary; b: StintSummary; rows: ComparisonRow[]; m: RaceStrategyMessages }) {
  const heading = "px-3 py-2 text-app-compact font-normal text-app-text-muted";
  return <>
    <h3 className="text-app-label font-semibold text-app-text">{m.strategy_comparison_heading({ first: a.ordinal, second: b.ordinal })}</h3>
    <table className="mt-2 w-full min-w-[52rem] table-fixed text-left text-app-label tabular-nums">
      <thead><tr className="border-b border-app-border">
        <th scope="col" className={`${heading} pl-0`}>{m.strategy_metric()}</th>
        <th scope="col" className={heading}>{m.strategy_stint({ ordinal: a.ordinal })}</th>
        <th scope="col" className={heading}>{m.strategy_stint({ ordinal: b.ordinal })}</th>
        <th scope="col" className={heading}>{m.strategy_difference()}</th>
      </tr></thead>
      <tbody>{rows.map((row) => <tr key={row.label} className="border-b border-app-border/50 align-top last:border-0">
        <th scope="row" className="py-1.5 pr-3 font-normal text-app-text-muted">{row.label}</th>
        <td className="px-3 py-1.5 text-app-text">{row.first}</td>
        <td className="px-3 py-1.5 text-app-text">{row.second}</td>
        <td className={`px-3 py-1.5 ${/^[+-]?\d/.test(row.diff) ? "font-semibold text-app-text" : "text-app-compact text-app-text-muted"}`}>{row.diff}</td>
      </tr>)}</tbody>
    </table>
    <div className="mt-2 text-app-compact">
      <Link className={`rounded text-app-accent hover:underline ${focusRing}`} to="/$gameid/sessions/$sessionId/analyse/debrief" params={{ gameid: getGame(gameId).routePrefix, sessionId: String(a.sessionId) }} search={true} hash={`stint-${encodeURIComponent(a.id)}`}>{m.strategy_evidence_link({ session: a.sessionId, stint: a.ordinal })}</Link>
    </div>
  </>;
}

function RateCell({ label, rate, stats, detail, share, title, m }: { label: string; rate: MetricRate; stats: Statistics | undefined; detail: string; share?: number; title: string; m: RaceStrategyMessages }) {
  const { strategyRateText: rateValue } = useStrategyFormat();
  const percentile = (value: number | null | undefined) => value == null ? "—" : rateValue({ ...rate, value });
  return <div className="min-w-0" title={title}>
    <h4 className="truncate text-app-compact text-app-text-muted">{label}</h4>
    <p className="whitespace-nowrap font-mono text-app-detail font-semibold tabular-nums text-app-text"><span className="font-sans text-app-compact font-normal text-app-text-muted">{m.strategy_percentile_p50()}</span> {percentile(stats?.p50)}</p>
    {share != null && <div aria-hidden="true" className="my-1 h-1 max-w-28 overflow-hidden rounded-full bg-app-border"><div className="h-full rounded-full bg-app-accent/70" style={{ width: `${share * 100}%` }} /></div>}
    <p className="text-app-compact tabular-nums text-app-text-muted">{m.strategy_percentile_p95()} {percentile(stats?.p95)} · {detail}</p>
  </div>;
}

function StintMetricRows({ stint, hasFuel, peakWear, m }: { stint: StintSummary; hasFuel: boolean; peakWear: number; m: RaceStrategyMessages }) {
  const { strategyRateText: rateValue } = useStrategyFormat();
  return <>
    {hasFuel && <section className="min-w-0 @3xl/stints:w-36 @3xl/stints:shrink-0">
      <RateCell label={m.strategy_fuel_rate()} rate={stint.fuel} stats={stint.rateStatistics?.fuel} detail={sampleLapsText(stint.fuel.eligibleLaps, m)} title={rateReason(stint.fuel, stint, m, rateValue)} m={m} />
    </section>}
    {hasTireData(stint) && <section className="col-span-2 grid min-w-0 flex-1 grid-cols-2 gap-3 @xl/stints:grid-cols-4">
      {stint.tires.map((rate, index) => {
        const stats = stint.rateStatistics?.tires[index];
        return <RateCell key={wheels[index]} label={wheelHeading(stint, index, m)} rate={rate} stats={stats} detail={sampleLapsText(rate.eligibleLaps, m)} share={stats?.p50 != null && peakWear > 0 ? stats.p50 / peakWear : undefined} title={rateReason(rate, stint, m, rateValue)} m={m} />;
      })}
    </section>}
  </>;
}

function StintAudit({ stint, showCold, hasFuel, m }: { stint: StintSummary; showCold: boolean; hasFuel: boolean; m: RaceStrategyMessages }) {
  const { strategyReasonText: reasonText, strategyRateText: rateValue, strategyFuelUsedText } = useStrategyFormat();
  return <div className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-1 break-words pt-2 text-app-label tabular-nums @2xl/stints:grid-cols-2 @5xl/stints:grid-cols-3">
    {showCold && <>{hasFuel && <p>{m.strategy_cold_fuel()}: {statsText(stint.fuel, stint.coldRateStatistics, m, rateValue)} · {sampleLapsText(stint.coldLaps ?? 0, m)}</p>}
      {stint.tires.map((rate, index) => <p key={wheels[index]}>{m.strategy_cold_wear()} · {wheelHeading(stint, index, m)}: {statsText(rate, stint.coldTireRateStatistics?.[index], m, rateValue)}</p>)}</>}
    {hasFuel && <p>{m.strategy_fuel_rate()}: {rateReason(stint.fuel, stint, m, rateValue)} · {m.strategy_eligible_laps({ count: stint.fuel.eligibleLaps })}</p>}
    {hasTireData(stint) && stint.tires.map((rate, index) => <p key={wheels[index]}>{wheelHeading(stint, index, m)}: {rateReason(rate, stint, m, rateValue)} · {m.strategy_eligible_laps({ count: rate.eligibleLaps })}</p>)}
    <p>{m.strategy_fuel_coverage()}: {stint.measuredFuelUsed == null ? "—" : strategyFuelUsedText(stint.measuredFuelUsed, stint.fuelUnit)} · {coverageText(stint.fuelCoverage, m)}</p>
    <p>{m.strategy_average_lap()}: {stint.averageLapSeconds == null ? "—" : formatLapSeconds(stint.averageLapSeconds)}</p>
    <p>{driverText(stint.driverKey, m)}</p>
    <p>{m.strategy_completed_laps({ count: stint.completedLaps })} · {m.strategy_pace_laps({ count: stint.paceLaps })}</p>
    <p>{confidenceText(stint.boundary.confidence, m)} · {reasonText(stint.boundary.reason)}</p>
    <p>{m.strategy_exclusions({ count: stint.exclusions.reduce((sum, item) => sum + item.count, 0) })}</p>
    {stint.exclusions.map((item) => <p key={item.reason}>{reasonText(item.reason)}: {item.count}</p>)}
  </div>;
}

function StintRow({ stint, selectable, checked, selectionFull, showCold, showDriver, hasFuel, peakWear, onSelect, m }: {
  stint: StintSummary; selectable: boolean; checked: boolean; selectionFull: boolean; showCold: boolean; showDriver: boolean; hasFuel: boolean; peakWear: number;
  onSelect(checked: boolean): void; m: RaceStrategyMessages;
}) {
  const evidence = hasStintEvidence(stint);
  const metricRows = <StintMetricRows stint={stint} hasFuel={hasFuel} peakWear={peakWear} m={m} />;
  const audit = <StintAudit stint={stint} showCold={showCold} hasFuel={hasFuel} m={m} />;
  const locked = !checked && selectionFull;
  const lapRange = stint.firstLapNumber == null ? "—" : `${stint.firstLapNumber}–${stint.lastLapNumber ?? "?"}`;
  const layout = "grid min-w-0 grid-cols-2 gap-3 @3xl/stints:flex @3xl/stints:gap-6";
  return <article id={`stint-${stint.id}`} className={`min-w-0 px-3 py-3 ${checked ? "bg-app-accent/5" : ""}`}>
    <div className={layout}>
      <header className="col-span-2 min-w-0 @3xl/stints:w-44 @3xl/stints:shrink-0">
        <h3 className="text-app-subtext font-semibold text-app-text">{m.strategy_stint({ ordinal: stint.ordinal })}</h3>
        <p className="text-app-compact text-app-text-muted">{m.strategy_stint_lap_range({ range: lapRange })} · {statusText(stint.status, m)}</p>
        {showDriver && <p className="text-app-compact text-app-text-muted">{driverText(stint.driverKey, m)}</p>}
        {selectable && <label className={`mt-1 inline-flex min-h-6 items-center gap-1.5 text-app-label ${locked ? "cursor-not-allowed text-app-text-muted" : "cursor-pointer text-app-text"}`}>
          <input type="checkbox" checked={checked} disabled={locked} aria-label={m.strategy_compare_stint({ ordinal: stint.ordinal })} aria-describedby={locked ? "stint-selection-limit" : undefined} onChange={(event) => onSelect(event.target.checked)} className={checkboxClass} />
          {m.strategy_compare()}
        </label>}
      </header>
      <div className="min-w-0 @3xl/stints:w-24 @3xl/stints:shrink-0">
        <h4 className="text-app-compact text-app-text-muted">{m.strategy_average_lap()}</h4>
        <p className="font-mono text-app-detail font-semibold tabular-nums text-app-text">{stint.averageLapSeconds == null ? "—" : formatLapSeconds(stint.averageLapSeconds)}</p>
      </div>
      {evidence && metricRows}
    </div>
    <Disclosure className="mt-2 text-app-label text-app-text-muted" summary={m.strategy_stint_details()}>
      {!evidence && <div className={`${layout} pt-2`}>{metricRows}</div>}
      {audit}
    </Disclosure>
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
  return <div role="alert" className="flex flex-wrap items-center gap-2 px-3 py-2 text-app-label text-status-danger">{m.common_error()}: {m.strategy_stints_error()} <Button variant="app-ghost" size="app-sm" onClick={onRetry}>{m.strategy_retry()}</Button></div>;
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

type StintFilters = ReturnType<typeof useStintFilters>;

function ChartBody({ stintsLoading, lapQuery, stints, laps, hasFuel, filters, focusedLapId, m }: {
  stintsLoading: boolean; lapQuery: { isError: boolean; isLoading: boolean; refetch(): unknown }; stints: StintSummary[]; laps: StrategyLapMetric[]; hasFuel: boolean; filters: StintFilters; focusedLapId: number | null; m: RaceStrategyMessages;
}) {
  if (lapQuery.isError) return <RetryError onRetry={() => void lapQuery.refetch()} m={m} />;
  if (stintsLoading || lapQuery.isLoading) return <p role="status" className="px-3 py-2 text-app-label text-app-text-muted">{m.common_loading()}</p>;
  return <StintCharts stints={stints} laps={laps} hasFuel={hasFuel} population={filters.population} selectedCompound={filters.selectedCompound} showP50={filters.showP50} showP95={filters.showP95} focusedLapId={focusedLapId} onFocusLap={filters.setFocusedLapId} />;
}

function StintChartPanel({ stintsLoading, lapQuery, stints, laps, hasFuel, filters, focusedLap, m }: {
  stintsLoading: boolean; lapQuery: { isError: boolean; isLoading: boolean; refetch(): unknown }; stints: StintSummary[]; laps: StrategyLapMetric[]; hasFuel: boolean; filters: StintFilters; focusedLap: StrategyLapMetric | undefined; m: RaceStrategyMessages;
}) {
  const hasMeasurements = hasFuel || hasTireLapData(laps);
  return <div data-testid="stint-summary-chart" role="region" aria-label={m.strategy_chart_label()} className="min-w-0">
    <ChartControls showPercentiles={hasMeasurements} filters={filters} m={m} />
    <ChartBody stintsLoading={stintsLoading} lapQuery={lapQuery} stints={stints} laps={laps} hasFuel={hasFuel} filters={filters} focusedLapId={focusedLap?.lapId ?? null} m={m} />
    {hasMeasurements && <div className="flex min-h-14 items-center border-t border-app-border px-3 py-2">
      {focusedLap ? <FocusedLapReadout lap={focusedLap} hasFuel={hasFuel} m={m} /> : <p role="status" className="text-app-label text-app-text-muted">{m.strategy_lap_select_guidance()}</p>}
    </div>}
  </div>;
}

function ComparisonSection({ gameId, pair, hasFuel, comparisonRef, m }: { gameId: GameId; pair: [StintSummary, StintSummary]; hasFuel: boolean; comparisonRef: RefObject<HTMLDivElement | null>; m: RaceStrategyMessages }) {
  const { strategyRateText: rateValue, strategyFuelUsedText, weatherText } = useStrategyFormat();
  const rows = comparisonRows(pair[0], pair[1], hasFuel, gameId === "fm-2023", m, rateValue, strategyFuelUsedText, weatherText);
  return <div ref={comparisonRef} id="stint-comparison" data-testid="stint-comparison" role="region" aria-label={m.strategy_compare()} tabIndex={-1} aria-live="polite" className="overflow-x-auto border-t border-app-border px-3 py-3 outline-none">
    <ComparisonTable gameId={gameId} a={pair[0]} b={pair[1]} rows={rows} m={m} />
  </div>;
}

function StintRows({ stints, selectedIds, selectionFull, showCold, hasFuel, onSelect, m }: {
  stints: StintSummary[]; selectedIds: string[]; selectionFull: boolean; showCold: boolean; hasFuel: boolean; onSelect(id: string, checked: boolean): void; m: RaceStrategyMessages;
}) {
  const peakWear = Math.max(0, ...stints.flatMap((stint) => stint.rateStatistics?.tires.map((stats) => stats.p50 ?? 0) ?? []));
  const showDriver = new Set(stints.map((stint) => stint.driverKey)).size > 1;
  return <div data-testid="stint-summary-cards" role="region" aria-label={m.strategy_stint_summary_label()} className="min-w-0 divide-y divide-app-border border-t border-app-border">
    {[...stints].sort((a, b) => Number(hasStintEvidence(b)) - Number(hasStintEvidence(a))).map((stint) => <StintRow key={stint.id} stint={stint} selectable={stints.length > 1} checked={selectedIds.includes(stint.id)} selectionFull={selectionFull} showCold={showCold} showDriver={showDriver} hasFuel={hasFuel} peakWear={peakWear}
      onSelect={(checked) => onSelect(stint.id, checked)} m={m} />)}
  </div>;
}

function StintsStatus({ query, empty, m }: { query: { isLoading: boolean; isError: boolean; refetch(): unknown }; empty: boolean; m: RaceStrategyMessages }) {
  if (query.isLoading) return <p role="status" className="px-3 py-2 text-app-label text-app-text-muted">{m.common_loading()}</p>;
  if (query.isError) return <RetryError onRetry={() => void query.refetch()} m={m} />;
  return empty ? <p role="status" className="px-3 py-2 text-app-label text-app-text-muted">{m.strategy_stints_empty()}</p> : null;
}

function CompareBar({ count, onView, m }: { count: number; onView(): void; m: RaceStrategyMessages }) {
  return <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 border-t border-app-border px-3 py-1.5 text-app-label text-app-text-muted">
    <span role="status">{m.strategy_compare_selected({ count })}</span>
    {count === 2 && <>
      <span id="stint-selection-limit" className="text-app-compact">{m.strategy_remove_first()}</span>
      <Button variant="app-outline" size="app-sm" className="ml-auto" onClick={onView}>{m.strategy_view_comparison()}</Button>
    </>}
  </div>;
}

export function StrategyStints({ gameId, sessionId }: { gameId: GameId; sessionId: number }) {
  const supportsStrategy = useSupportsStrategy();
  const query = useStrategyStints(gameId, sessionId);
  const lapQuery = useStrategyLapMetrics(gameId, sessionId);
  const stints = query.data?.stints ?? [];
  const laps = lapQuery.data?.laps ?? [];
  const filters = useStintFilters(gameId, sessionId, laps);
  const hasFuel = hasFuelData(stints, laps);
  const { selectedIds, setSelectedIds } = filters;
  const focusedLap = laps.find((lap) => lap.lapId === filters.focusedLapId);
  const selected = stints.filter((stint) => selectedIds.includes(stint.id));
  const pair = selected.length === 2 ? selected as [StintSummary, StintSummary] : null;
  const setSelected = (id: string, checked: boolean) => setSelectedIds((ids) => checked ? [...ids, id] : ids.filter((item) => item !== id));
  const { comparisonRef, focusComparison } = useComparisonFocus(selected.length);
  return <section data-testid="stint-analysis" aria-labelledby="stint-analysis-title" className="@container/stints min-w-0 overflow-hidden">
    <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-app-border px-3 py-1.5">
      <h2 id="stint-analysis-title" className="text-app-subtext font-semibold text-app-text">{m.strategy_title()}</h2>
      {supportsStrategy && <Link className={`rounded px-2 py-1 text-app-label text-app-accent transition-colors hover:bg-app-accent/10 ${focusRing}`} to="/$gameid/strategy" params={{ gameid: getGame(gameId).routePrefix }} search={{ sessionId }}>{m.race_plan_generate()}</Link>}
    </div>
    <StintsStatus query={query} empty={stints.length === 0} m={m} />
    {stints.length > 0 && <StintChartPanel stintsLoading={query.isLoading} lapQuery={lapQuery} stints={stints} laps={laps} hasFuel={hasFuel} filters={filters} focusedLap={focusedLap} m={m} />}
    {stints.length > 1 && <CompareBar count={selected.length} onView={focusComparison} m={m} />}
    {pair && <ComparisonSection gameId={gameId} pair={pair} hasFuel={hasFuel} comparisonRef={comparisonRef} m={m} />}
    {stints.length > 0 && <StintRows stints={stints} selectedIds={selectedIds} selectionFull={pair != null} showCold={stints.some(hasColdData)} hasFuel={hasFuel} onSelect={setSelected} m={m} />}
  </section>;
}
