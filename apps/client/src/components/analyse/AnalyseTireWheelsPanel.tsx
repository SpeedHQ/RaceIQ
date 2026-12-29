import { getGame } from "@raceiq/shared/games/registry"
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities"
import type { AnalysisTelemetryMetric } from "@raceiq/shared/games/types";
import type { GameId } from "@raceiq/shared/games/ids";
import { useTirePressureOptimal } from "@raceiq/client-platform/hooks/catalog-queries";
import type { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { brakeTempColor, tireHealthColor, tirePressureColor, tireTempColor, wearRateColor } from "@raceiq/scene-3d/vehicle-dynamics";
import { m } from "@raceiq/client-platform/messages";
import { WheelTable } from "./WheelTable";
import { semanticWheelNumbers, type SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { hasSurfaceTemperatureProfile } from "@raceiq/scene-3d/tire-temperature-profile"
import { colored, hasReading, hasSurfaceAndInnerTemperatures, isPitSnapshot, metricReadings, readingCell, UNAVAILABLE, wheelRow, type WheelReadings } from "./wheel-cells";
interface WearRate {
  FL: number;
  FR: number;
  RL: number;
  RR: number;
}
interface Props {
  frame: SemanticAnalysisFrame;
  gameId: GameId;
  units: ReturnType<typeof useUnits>;
  wearRate: WearRate | null;
}
type Units = Props["units"];

const temperatureText = (value: number, units: Units) => `${units.temp(value).toFixed(0)}${units.tempLabel}`;

export function AnalyseTireWheelsPanel({ frame, gameId, units, wearRate }: Props) {
  const adapter = getGame(gameId);
  const analysis = resolveAnalysisTelemetry(adapter);
  const carId = typeof frame.values["identity.car-id"] === "string" ? frame.values["identity.car-id"] : undefined;
  const optimalPressure = useTirePressureOptimal(gameId, carId);
  const rows = [
    rotationRow(metricReadings(frame, analysis.wheelRotation)),
    ...temperatureRows(frame, analysis.tireTemperature, units),
    healthRow(frame, analysis.tireHealth, adapter.tireHealthThresholds ?? { green: 0.7, yellow: 0.4 }),
    ...(analysis.tireWearRate.source !== "unavailable" ? [wearRateRow(wearRate)] : []),
    ...brakeRows(semanticWheelNumbers(frame, "brakes.brake-temp"), units),
    ...pressureRows(frame, analysis.tirePressure, optimalPressure),
  ];
  return <div className="text-app-compact font-mono"><WheelTable title={m.analyse_wheels_wheels()} borderTop rows={rows} /></div>;
}

function rotationRow(speeds: WheelReadings) {
  return wheelRow(m.analyse_wheels_rotation_s(), (index) => readingCell(speeds[index], (speed) => Math.abs(speed).toFixed(1)));
}

function temperatureRows(frame: SemanticAnalysisFrame, metric: AnalysisTelemetryMetric, units: Units) {
  const main = metricReadings(frame, metric);
  const core = semanticWheelNumbers(frame, "tire.temperature.core");
  const carcass = semanticWheelNumbers(frame, "tire.temperature.carcass.representative");
  const row = (label: string, readings: WheelReadings) => temperatureRow(label, readings, units);
  const interiorRows = [
    ...(hasReading(carcass) ? [row(m.label_carcass(), carcass)] : []),
    ...(hasReading(core) ? [row(m.label_core(), core)] : []),
  ];
  if (hasSurfaceTemperatureProfile(frame)) {
    return [
      ...(hasReading(main) ? [row(m.label_surface(), main)] : []),
      row(m.label_inner(), semanticWheelNumbers(frame, "tire.temperature.surface.inner")),
      row(m.label_middle(), semanticWheelNumbers(frame, "tire.temperature.surface.middle")),
      row(m.label_outer(), semanticWheelNumbers(frame, "tire.temperature.surface.outer")),
      ...interiorRows,
    ];
  }
  const singleLabel = isPitSnapshot(metric) ? m.analyse_wheels_pit_temp() : m.analyse_wheels_temp();
  return [row(hasSurfaceAndInnerTemperatures(metric, main, core, carcass) ? m.label_surface() : singleLabel, main), ...interiorRows];
}

function temperatureRow(label: string, readings: WheelReadings, units: Units) {
  return wheelRow(label, (index, wheel) => temperatureCell(readings[index] ?? null, `${wheel} ${label}`, units));
}

function temperatureCell(value: number | null, name: string, units: Units) {
  const text = value == null ? m.analyse_unavailable() : temperatureText(value, units);
  return <span title={`${name}: ${text}`} aria-label={`${name}: ${text}`} style={value == null ? undefined : { color: tireTempColor(value, units.thresholds) }}>{value == null ? UNAVAILABLE : text}</span>;
}

function healthRow(frame: SemanticAnalysisFrame, metric: AnalysisTelemetryMetric, thresholds: { green: number; yellow: number }) {
  const wear = metricReadings(frame, metric);
  return wheelRow(isPitSnapshot(metric) ? m.analyse_wheels_pit_health() : m.analyse_wheels_health(), (index) =>
    readingCell(wear[index], (value) => colored(`${((1 - value) * 100).toFixed(1)}%`, tireHealthColor(value, thresholds))));
}

function wearRateRow(wearRate: WearRate | null) {
  return wheelRow(m.analyse_wheels_wear_s(), (_index, wheel) => wearRate
    ? colored(`${(wearRate[wheel] * 100).toFixed(3)}%`, wearRateColor(wearRate[wheel] * 100))
    : colored("—", wearRateColor(null)));
}

const eitherFrontAboveZero = (readings: WheelReadings) => (readings[0] ?? 0) > 0 || (readings[1] ?? 0) > 0;

function brakeRows(temperatures: WheelReadings, units: Units) {
  if (!eitherFrontAboveZero(temperatures)) return [];
  return [wheelRow(m.analyse_wheels_brake(), (index) =>
    readingCell(temperatures[index], (value) => colored(temperatureText(value, units), brakeTempColor(value, index >= 2))))];
}

function pressureRows(frame: SemanticAnalysisFrame, metric: AnalysisTelemetryMetric, optimal: ReturnType<typeof useTirePressureOptimal>) {
  const pressures = metricReadings(frame, metric);
  if (!eitherFrontAboveZero(pressures)) return [];
  const cold = metric.source !== "unavailable" && metric.display === "cold-pressure";
  return [wheelRow(`${cold ? m.analyse_wheels_cold_pressure() : m.analyse_wheels_pressure()} (psi)`, (index) =>
    readingCell(pressures[index], (value) => colored(value.toFixed(1), cold ? "var(--app-text)" : tirePressureColor(value, optimal))))];
}
