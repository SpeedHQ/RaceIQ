import type { LapTrace } from "@raceiq/analysis-core/racing/laps/trace/types";
import type { LaneSeries } from "./Lane";

export function inputLaneSeries(traces: LapTrace[], primaryLapId: number | null, channel: "brake" | "throttle" | "speedKmh"): LaneSeries[] {
  return traces.map((trace) => ({
    x: trace.frac,
    values: trace[channel],
    color: trace.lapId === primaryLapId ? "var(--app-accent)" : "color-mix(in srgb, var(--app-text-dim) 35%, transparent)",
    width: trace.lapId === primaryLapId ? 1.8 : 1,
  }));
}
