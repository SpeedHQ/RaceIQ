import type { AnalysisTelemetryMetric } from "@raceiq/shared/games/types";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import { resolveBalance, resolveGripDemand } from "@raceiq/analysis-core/racing/analysis/metric-values";
import { suspensionCompressionBias } from "@raceiq/analysis-core/racing/analysis/laps/physics/vehicle";
import { getGame } from "@raceiq/shared/games/registry";
import { isTelemetryVariableId, getTelemetryVariable } from "@raceiq/shared/telemetry/catalog/query";
import type { ReplayPart, ReplaySession, SpectateLap, SpectateReading, SpectateSample } from "@raceiq/lap-replay-contracts";
import { readableValue } from "./spectate-values";

export interface SpectateChannel {
  id: string;
  label: string;
  unit: string;
  components: readonly { key: string; label: string }[];
  derived?: "delta" | "g-force" | "balance" | "grip" | "compression-bias" | "wear-rate";
  metric?: AnalysisTelemetryMetric;
  delta?: { distance: readonly number[]; values: readonly number[] };
  wearRate?: { a: readonly { time: number; run: number; rates: readonly (number | null)[] }[]; b: readonly { time: number; run: number; rates: readonly (number | null)[] }[] };
}
const numeric = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const hasNumber = (value: unknown) => numeric(value) || (Array.isArray(value) && value.some(numeric));

const numericIdsByPart = new WeakMap<ReplayPart, readonly string[]>();
/** Channels with a number in the part, in the order in which its samples first show one. */
function partNumericIds(part: ReplayPart): readonly string[] {
  const known = numericIdsByPart.get(part);
  if (known) return known;
  const found: { id: string; first: number }[] = [];
  for (const channel of part.channels.values()) {
    const first = part.samples.frame.findIndex((frame) => hasNumber(readableValue(channel.semanticId, channel.valueAt(frame), channel.qualityAt(frame))));
    if (first >= 0) found.push({ id: channel.semanticId, first });
  }
  const ids = found.sort((left, right) => left.first - right.first).map(({ id }) => id);
  numericIdsByPart.set(part, ids);
  return ids;
}

function addRecordedNumericIds(samples: SpectateLap["samples"], ids: Set<string>) {
  for (const { values } of samples) {
    for (const id in values) {
      if (!ids.has(id) && Object.hasOwn(values, id) && hasNumber(values[id])) ids.add(id);
    }
  }
}

function collectNumericIds(lap: SpectateLap, ids: Set<string>) {
  if (!lap.parts) return addRecordedNumericIds(lap.samples, ids);
  for (const part of lap.parts.source.parts) {
    if (part) for (const id of partNumericIds(part.data)) ids.add(id);
  }
}
function metricHasData(metric: unknown, ids: Set<string>): boolean {
  const binding = (metric as { binding?: { kind?: string; semanticId?: string; requires?: readonly string[] } } | null)?.binding;
  if (binding?.kind === "value") return !!binding.semanticId && ids.has(binding.semanticId);
  return binding?.kind === "derived" && !!binding.requires?.length && binding.requires.every((id) => ids.has(id));
}

export function buildSpectateChannels(pair: ReplaySession): SpectateChannel[] {
  const numericIds = new Set<string>();
  collectNumericIds(pair.a, numericIds);
  if (pair.b) collectNumericIds(pair.b, numericIds);
  const channels: SpectateChannel[] = [];
  for (const id of numericIds) {
    if (!isTelemetryVariableId(id)) continue;
    if (id === "timing.current-lap" || id === "timing.current-race-time"
      || id === "timing.distance-traveled" || id === "timing.lap-fraction") continue;
    const meta = getTelemetryVariable(id);
    if (id === "fuel.ers-deploy-mode" || meta.valueType !== "number") continue;
    const components =
      meta.shape === "per-wheel"
        ? ["FL", "FR", "RL", "RR"].map((label, i) => ({ key: String(i), label }))
        : meta.shape === "vector" || meta.shape === "array"
          ? meta.dimensions.map((label, i) => ({ key: String(i), label: label || String(i + 1) }))
          : [{ key: "", label: "" }];
    channels.push({ id, label: meta.label, unit: meta.canonicalUnit, components });
  }
  const analysis = resolveAnalysisTelemetry(getGame(pair.gameId));
  for (const [name, metric, derivation, label, unit] of [
    ["gForce", analysis.gForce, "g-force-v1", "G force", "g"],
    ["balance", analysis.balance, "physical-balance-v1", "Balance", "ratio"],
    ["gripDemand", analysis.gripDemand, "friction-circle-v1", "Grip demand", "ratio"],
  ] as const) {
    const isGrip = name === "gripDemand";
    const supported = isGrip
      ? metric.source !== "unavailable" && (metric.binding?.kind === "value" || (metric.binding?.kind === "derived" && metric.binding.derivation === derivation))
      : metric.source === "derived" && metric.binding?.kind === "derived" && metric.binding.derivation === derivation;
    if (!supported || !metricHasData(metric, numericIds)) continue;
    channels.push({
      id: `derived.${name}`,
      label,
      unit,
      metric,
      components: isGrip ? ["FL", "FR", "RL", "RR"].map((label, i) => ({ key: String(i), label })) : [{ key: "", label: "" }],
      derived: name === "gForce" ? "g-force" : name === "balance" ? "balance" : "grip",
    });
  }
  const compressionMetric = analysis.suspensionCompressionBias;
  if (compressionMetric.source === "derived" && compressionMetric.binding?.kind === "derived" && compressionMetric.binding.derivation === "compression-bias-v1" && metricHasData(compressionMetric, numericIds)) {
    channels.push({
      id: "derived.suspensionCompressionBias",
      label: "Compression bias",
      unit: "ratio",
      metric: compressionMetric,
      components: [
        { key: "front", label: "Front" },
        { key: "left", label: "Left" },
      ],
      derived: "compression-bias",
    });
  }
  const wearMetric = analysis.tireWearRate;
  if (wearMetric.source === "derived" && wearMetric.binding?.kind === "derived" && wearMetric.binding.derivation === "wear-rate-v1" && (hasFourNumericValues(pair.a.samples, wearMetric.binding.requires[0]!) || (!!pair.b && hasFourNumericValues(pair.b.samples, wearMetric.binding.requires[0]!)))) {
    const semanticId = wearMetric.binding.requires[0]!;
    channels.push({
      id: "derived.tireWearRate",
      label: "Tire wear rate",
      unit: "fraction/s",
      metric: wearMetric,
      components: ["FL", "FR", "RL", "RR"].map((label, i) => ({ key: String(i), label })),
      derived: "wear-rate",
      wearRate: { a: buildWearHistory(pair.a.samples, semanticId), b: pair.b ? buildWearHistory(pair.b.samples, semanticId) : [] },
    });
  }
  if (pair.b && pair.comparison.traces?.distance.length && pair.comparison.timeDelta?.some(numeric)) {
    channels.push({
      id: "comparison.time-delta",
      label: "Time delta",
      unit: "s",
      components: [{ key: "", label: "" }],
      derived: "delta",
      delta: { distance: pair.comparison.traces.distance, values: pair.comparison.timeDelta },
    });
  }
  return channels;
}

function finiteWheels(value: unknown): value is number[] {
  return Array.isArray(value) && value.length >= 4 && value.slice(0, 4).every(numeric);
}
function hasFourNumericValues(samples: readonly SpectateSample[], semanticId: string): boolean {
  return samples.some((sample) => finiteWheels(sample.values[semanticId]));
}

function buildWearHistory(samples: ReplaySession["a"]["samples"], semanticId: string): { time: number; run: number; rates: readonly (number | null)[] }[] {
  const result: { time: number; run: number; rates: readonly (number | null)[] }[] = [];
  let previous: { time: number; run: number; wheels: number[] } | null = null;
  for (const sample of samples) {
    const wheels = sample.values[semanticId];
    if (!finiteWheels(wheels)) {
      previous = null;
      continue;
    }
    result.push({
      time: sample.time,
      run: sample.run,
      rates:
        previous && previous.run === sample.run && sample.time > previous.time
          ? wheels.slice(0, 4).map((value, index) => (value - previous!.wheels[index]!) / (sample.time - previous!.time))
          : [null, null, null, null],
    });
    previous = { time: sample.time, run: sample.run, wheels: wheels.slice(0, 4) };
  }
  return result;
}

const finiteOrNull = (value: unknown): number | null => (numeric(value) ? value : null);

/** Time delta at a lap distance, interpolated between the comparison grid's points. */
function deltaValue(distance: number | null | undefined, delta: SpectateChannel["delta"]): number | null {
  if (distance == null || !delta?.distance.length) return null;
  const { distance: grid, values } = delta;
  if (distance < grid[0]! || distance > grid.at(-1)!) return null;
  const after = firstReaching(grid, distance);
  if (grid[after] === distance) return finiteOrNull(values[after]);
  return interpolate(grid, values, after - 1, distance);
}

/** Index of the first grid point at or past `position`. */
function firstReaching(grid: readonly number[], position: number): number {
  let lo = 0,
    hi = grid.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (grid[mid]! < position) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function interpolate(grid: readonly number[], values: readonly number[], before: number, position: number): number | null {
  const after = before + 1,
    left = values[before],
    right = values[after];
  if (!numeric(left) || !numeric(right) || grid[after]! <= grid[before]!) return null;
  return left + ((right - left) * (position - grid[before]!)) / (grid[after]! - grid[before]!);
}

const derivedBinding = (metric: AnalysisTelemetryMetric) => (metric.source === "derived" && metric.binding?.kind === "derived" ? metric.binding : null);

/** The signals behind a derived metric, or null when it is not derived in the expected way. */
function requiredSignals(metric: AnalysisTelemetryMetric, derivation: string): readonly string[] | null {
  const binding = derivedBinding(metric);
  return binding?.derivation === derivation ? binding.requires : null;
}

function wearRateValue(reading: SpectateReading, channel: SpectateChannel, metric: AnalysisTelemetryMetric, component: string, side: "a" | "b"): number | null {
  const required = requiredSignals(metric, "wear-rate-v1");
  if (!required || !channel.wearRate || !finiteWheels(reading.values[required[0]!])) return null;
  const entry = wearEntryAt(channel.wearRate[side], reading.time);
  return entry && finiteOrNull(entry.rates[Number(component)]);
}

type WearEntry = NonNullable<SpectateChannel["wearRate"]>["a"][number];

/** The recorded interval that holds `time`; null before the first sample, after the last one and between two runs. */
function wearEntryAt(history: readonly WearEntry[], time: number): WearEntry | null {
  let lo = 0,
    hi = history.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (history[mid]!.time < time) lo = mid + 1;
    else hi = mid;
  }
  if (history[lo]?.time === time) return history[lo]!;
  const current = history[lo - 1],
    next = history[lo];
  return current && next && current.run === next.run ? current : null;
}

function compressionBiasValue(reading: SpectateReading, metric: AnalysisTelemetryMetric, component: string): number | null {
  const required = requiredSignals(metric, "compression-bias-v1");
  const raw = required && reading.values[required[0]!];
  if (!finiteWheels(raw)) return null;
  const values = suspensionCompressionBias([raw[0]!, raw[1]!, raw[2]!, raw[3]!]);
  if (component === "front") return values.front;
  return component === "left" ? values.left : null;
}

function gForceValue(reading: SpectateReading, metric: AnalysisTelemetryMetric): number | null {
  const required = derivedBinding(metric)?.requires;
  if (!required || required.some((id) => !numeric(reading.values[id]))) return null;
  const x = reading.values[required[0]!],
    z = reading.values[required[1]!];
  return typeof x === "number" && typeof z === "number" ? Math.hypot(x, z) / 9.80665 : null;
}

function balanceValue(reading: SpectateReading, metric: AnalysisTelemetryMetric): number | null {
  if (!derivedBinding(metric)) return null;
  return resolveBalance({ values: reading.values }, metric)?.balance ?? null;
}

function derivedValue(reading: SpectateReading, channel: SpectateChannel, component: string, side: "a" | "b"): number | null {
  const metric = channel.metric;
  if (!metric || metric.source === "unavailable") return null;
  switch (channel.derived) {
    case "grip": return finiteOrNull(resolveGripDemand({ values: reading.values }, metric)[Number(component)]);
    case "wear-rate": return wearRateValue(reading, channel, metric, component, side);
    case "compression-bias": return compressionBiasValue(reading, metric, component);
    case "g-force": return gForceValue(reading, metric);
    default: return balanceValue(reading, metric);
  }
}

/** A recorded scalar for the empty component, otherwise one entry of a per-wheel or vector reading. */
function recordedValue(raw: unknown, component: string): number | null {
  if (component === "") return finiteOrNull(raw);
  if (Array.isArray(raw)) return finiteOrNull(raw[Number(component)]);
  if (!raw || typeof raw !== "object") return null;
  const values = raw as Record<string, unknown>;
  return finiteOrNull(values[component] ?? values[["FL", "FR", "RL", "RR"][Number(component)] ?? component]);
}

export function channelValue(reading: SpectateReading | null, channel: SpectateChannel, component: string, side: "a" | "b" = "a"): number | null {
  if (channel.derived === "delta") return deltaValue(reading?.distance, channel.delta);
  if (channel.derived && reading) return derivedValue(reading, channel, component, side);
  return recordedValue(reading?.values[channel.id], component);
}
