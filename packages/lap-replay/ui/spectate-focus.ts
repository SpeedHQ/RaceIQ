import { hasTelemetryGap } from "../shared/prepare-samples";
import { resolveBalance } from "@raceiq/analysis-core/racing/analysis/metric-values";
import { getGame } from "@raceiq/shared/games/registry";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import { controlInputPercent } from "@raceiq/scene-3d/vehicle-dynamics";
import { isLapComplete } from "./spectate-frames";
import { spectateSamplePosition } from "./spectate-replay";
import type { ReplaySession, SpectateSample } from "@raceiq/lap-replay-contracts";

const energyChannels = {
  battery: { id: "fuel.battery-charge-fraction", maximum: 1 },
  "state-of-charge": { id: "fuel.state-of-charge", maximum: 100 },
  "virtual-energy": { id: "fuel.virtual-energy", maximum: 1 },
} as const;
type EnergyFocusMode = keyof typeof energyChannels;
export type SpectateFocusMode = "inputs" | "ers" | EnergyFocusMode | "balance" | "speed";
export interface FocusLegendEntry { label: string; token: string }
export interface SpectateFocus {
  mode: SpectateFocusMode;
  legend: readonly FocusLegendEntry[];
  color: (sample: SpectateSample) => string;
}
export const FOCUS_MODES: readonly { mode: SpectateFocusMode; label: string }[] = [
  { mode: "inputs", label: "Inputs" },
  { mode: "ers", label: "ERS mode" },
  { mode: "battery", label: "Battery charge" },
  { mode: "state-of-charge", label: "Battery state of charge" },
  { mode: "virtual-energy", label: "Virtual energy" },
  { mode: "balance", label: "Balance" },
  { mode: "speed", label: "Speed" },
];
const unavailable = { label: "Unavailable", token: "--app-text-muted" };
const inputLegend = [
  { label: "Brake", token: "--ch-brake" },
  { label: "Throttle", token: "--ch-throttle" },
  { label: "Coast / unavailable", token: unavailable.token },
];
export function inputFocusColor(sample: SpectateSample): string {
  const brake = numeric(sample, "inputs.brake"), throttle = numeric(sample, "inputs.accel");
  return brake !== null && controlInputPercent(brake) > 0 ? "--ch-brake"
    : throttle !== null && controlInputPercent(throttle) > 0 ? "--ch-throttle" : unavailable.token;
}
/** Displayed 0–1 pedal fraction for one control channel; absent or invalid samples read as released. */
export function inputChannelFraction(values: SpectateSample["values"], id: "inputs.accel" | "inputs.brake"): number {
  const value = values[id];
  return typeof value === "number" && Number.isFinite(value) ? controlInputPercent(value) / 100 : 0;
}
function numeric(sample: SpectateSample, id: string): number | null {
  const value = sample.values[id];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function ersDeployMode(sample: SpectateSample): number | null {
  const raw = sample.values["fuel.ers-deploy-mode"];
  const value = typeof raw === "string" && /^[0-3]$/.test(raw) ? Number(raw) : raw;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 3 ? value : null;
}

function energyFraction(sample: SpectateSample, mode: EnergyFocusMode): number | null {
  const { id, maximum } = energyChannels[mode];
  const value = numeric(sample, id);
  return value !== null && value >= 0 && value <= maximum ? value / maximum : null;
}

function isEnergyFocus(mode: SpectateFocusMode): mode is EnergyFocusMode {
  return Object.hasOwn(energyChannels, mode);
}

export function availableSpectateFocusModes({ a, b }: ReplaySession): SpectateFocusMode[] {
  const hasSample = (predicate: (sample: SpectateSample) => boolean) =>
    a.samples.some(predicate) || (b?.samples.some(predicate) ?? false);
  return FOCUS_MODES.map(({ mode }) => mode).filter((mode) => {
    if (mode === "ers") return hasSample((sample) => ersDeployMode(sample) !== null);
    if (isEnergyFocus(mode)) return hasSample((sample) => energyFraction(sample, mode) !== null);
    // Its colours compare each speed with the fastest one of the whole lap.
    if (mode === "speed") return isLapComplete(a);
    return true;
  });
}

/** One classifier and scale for both lap traces and both renderers. */
export function buildSpectateFocus(pair: ReplaySession, mode: SpectateFocusMode): SpectateFocus {
  if (mode === "inputs") return { mode, legend: inputLegend, color: inputFocusColor };
  if (mode === "ers") {
    const legend = [
      { label: "None", token: "--telemetry-ers-mode-none" },
      { label: "Medium", token: "--telemetry-ers-mode-medium" },
      { label: "Hotlap", token: "--telemetry-ers-mode-hotlap" },
      { label: "Overtake", token: "--telemetry-ers-mode-overtake" },
    ];
    return { mode, legend: [...legend, unavailable], color: (sample) => {
      const mode = ersDeployMode(sample);
      return mode === null ? unavailable.token : legend[mode].token;
    } };
  }
  if (isEnergyFocus(mode)) {
    const legend = [
      { label: "Low · below ⅓", token: "--telemetry-ers-mode-medium" },
      { label: "Mid · ⅓ to below ⅔", token: "--telemetry-ers-mode-hotlap" },
      { label: "High · ⅔ to 100%", token: "--telemetry-ers-mode-overtake" },
    ];
    return { mode, legend: [...legend, unavailable], color: (sample) => {
      const fraction = energyFraction(sample, mode);
      return fraction === null ? unavailable.token : legend[fraction < 1 / 3 ? 0 : fraction < 2 / 3 ? 1 : 2].token;
    } };
  }
  if (mode === "balance") {
    const metric = resolveAnalysisTelemetry(getGame(pair.gameId)).balance;
    const legend = [
      { label: "Understeer", token: "--balance-positive" },
      { label: "Neutral", token: "--balance-neutral" },
      { label: "Oversteer", token: "--balance-negative" },
    ];
    return { mode, legend: [...legend, unavailable], color: (sample) => {
      const balance = resolveBalance(sample, metric);
      return balance === null ? unavailable.token : balance.state === "understeer" ? legend[0].token : balance.state === "neutral" ? legend[1].token : legend[2].token;
    } };
  }
  let maximum = 0;
  for (const lap of [pair.a, ...(pair.b ? [pair.b] : [])]) for (const sample of lap.samples) {
    const speed = numeric(sample, "motion.speed");
    if (speed !== null) maximum = Math.max(maximum, speed);
  }
  const legend = [
    { label: "Low · 0–⅓ max", token: "--telemetry-ers-mode-medium" },
    { label: "Mid · ⅓–⅔ max", token: "--telemetry-ers-mode-hotlap" },
    { label: "High · ⅔–max", token: "--telemetry-ers-mode-overtake" },
  ];
  return { mode, legend: [...legend, unavailable], color: (sample) => {
    const speed = numeric(sample, "motion.speed");
    if (speed === null || speed < 0) return unavailable.token;
    return legend[maximum === 0 || speed < maximum / 3 ? 0 : speed < maximum * 2 / 3 ? 1 : 2].token;
  } };
}

/** Preserve native run boundaries, missing positions, and telemetry gaps. */
export function focusRuns(samples: readonly SpectateSample[], focus: SpectateFocus, maximumGapSeconds?: number) {
  const runs: { token: string; points: { x: number; z: number }[] }[] = [];
  let previous: SpectateSample | null = null;
  let run: (typeof runs)[number] | null = null;
  for (const sample of samples) {
    const pose = spectateSamplePosition(sample);
    if (!pose) { previous = null; run = null; continue; }
    const connected = previous && previous.run === sample.run && sample.time >= previous.time && !hasTelemetryGap(previous.time, sample.time, maximumGapSeconds);
    if (previous && connected) {
      const token = focus.color(sample);
      if (!run || run.token !== token) {
        const previousPose = spectateSamplePosition(previous);
        if (!previousPose) { run = null; previous = sample; continue; }
        run = { token, points: [{ x: previousPose.x, z: previousPose.z }] };
        runs.push(run);
      }
      run.points.push({ x: pose.x, z: pose.z });
    } else run = null;
    previous = sample;
  }
  return runs;
}
