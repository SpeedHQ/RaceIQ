import type { ReactNode } from "react";
import type { AnalysisTelemetryMetric } from "@raceiq/shared/games/types";
import { resolveWheelMetric } from "@raceiq/analysis-core/racing/analysis/metric-values";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";

export type WheelReadings = readonly [number | null, number | null, number | null, number | null];
type WheelName = "FL" | "FR" | "RL" | "RR";

export const NO_READINGS: WheelReadings = [null, null, null, null];
export const UNAVAILABLE = <span className="text-app-text-dim">—</span>;

export const colored = (text: string, color: string) => <span style={{ color }}>{text}</span>;

export const readingCell = (value: number | null | undefined, render: (value: number) => ReactNode): ReactNode =>
  value == null ? UNAVAILABLE : render(value);

export const wheelRow = (label: ReactNode, cell: (index: number, wheel: WheelName) => ReactNode) => ({
  label,
  fl: cell(0, "FL"),
  fr: cell(1, "FR"),
  rl: cell(2, "RL"),
  rr: cell(3, "RR"),
});

export const hasReading = (readings: WheelReadings) => readings.some((value) => value != null);

export function valueBinding(metric: AnalysisTelemetryMetric) {
  return metric.source !== "unavailable" && metric.binding?.kind === "value" ? metric.binding : undefined;
}

export function metricReadings(frame: SemanticAnalysisFrame, metric: AnalysisTelemetryMetric): WheelReadings {
  const binding = valueBinding(metric);
  return binding ? resolveWheelMetric(frame, binding) : NO_READINGS;
}

export const isPitSnapshot = (metric: AnalysisTelemetryMetric) => metric.source === "direct" && metric.freshness === "pit-snapshot";

/** True when the main reading is the tread surface and the game also reports a temperature inside the tire. */
export function hasSurfaceAndInnerTemperatures(metric: AnalysisTelemetryMetric, main: WheelReadings, core: WheelReadings, carcass: WheelReadings): boolean {
  return valueBinding(metric)?.semanticId === "tire.temperature.surface.representative"
    && hasReading(main)
    && (hasReading(core) || hasReading(carcass));
}
