import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import type { AnalysisTelemetryMetric, AnalysisTelemetryModel } from "@raceiq/shared/games/types";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import type {
  EngineerCornerDynamics,
  EngineerCornerPhase,
  EngineerDynamics,
  EngineerDynamicsMetric,
  EngineerDynamicsValue,
  EngineerToolResult,
} from "@raceiq/shared/racing/live/engineer-questions";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import { cornerPromptLabel, turnNumbers } from "@raceiq/shared/racing/tracks/segment-label";
import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { CONTROL_LOSS_YAW_ERR, isCornering } from "./laps/driving-style";
import { EventRun, eventDurations, groupEvents } from "./laps/insights/types";
import { suspensionCompressionBias, type SteerBalance, type WheelState } from "./laps/physics/vehicle";
import {
  resolveBalance,
  resolveGripDemand,
  resolveWheelMetric,
  resolveWheelStates,
  type SemanticMetricFrame,
} from "./metric-values";

export type WheelNumbers = readonly [number | null, number | null, number | null, number | null];

export interface FrameDynamics {
  balance: SteerBalance | null;
  wheelStates: readonly [WheelState | null, WheelState | null, WheelState | null, WheelState | null];
  gripUse: WheelNumbers;
  slipRatio: WheelNumbers;
  /** Radians, or the source's normalized signal for games that publish no physical angle. */
  slipAngle: WheelNumbers;
  lateralSlip: WheelNumbers;
  lateralG: number | null;
  longitudinalG: number | null;
  suspensionBias: { front: number; left: number } | null;
}

export interface LiveDynamicsLap {
  lap: number;
  valid: boolean;
  complete: boolean;
  packets: readonly TelemetryPacket[];
  lapFractions: readonly (number | null)[];
}

export interface CornerDynamicsInput {
  gameId: GameId;
  laps: readonly LiveDynamicsLap[];
  segments: readonly NamedSegment[];
  section?: string;
  /** Resolves `LIVE_DYNAMICS_SEMANTIC_IDS` for one packet. The returned frame is read immediately and may be reused. */
  readFrame: (packet: TelemetryPacket) => SemanticMetricFrame;
}

/** Every semantic value the dynamics resolvers read. */
export const LIVE_DYNAMICS_SEMANTIC_IDS = [
  "motion.speed",
  "motion.acceleration-x",
  "motion.acceleration-z",
  "motion.angular-velocity-y",
  "inputs.steer",
  "tires.wheel-rotation-speed",
  "tires.tire-radius",
  "tires.tire-slip-ratio",
  "tires.tire-slip-angle",
  "tires.normalized-tire-slip-angle",
  "tires.tire-combined-slip",
  "suspension.norm-suspension-travel",
] as const satisfies readonly TelemetryVariableId[];

const G = 9.81;
const RAD_TO_DEG = 180 / Math.PI;
const BRAKE_RELEASED = 255 * 0.05;
const THROTTLE_APPLIED = 255 * 0.2;
const SPUN_ROTATION_RAD = Math.PI / 2;
const MAX_CORNERS = 3;
const MAX_OPTIONS = 3;
const PHASES = ["entry", "middle", "exit"] as const satisfies readonly EngineerCornerPhase[];
const NO_WHEELS: WheelNumbers = [null, null, null, null];

// The panel resolves these for AMS2 even though its adapter declares them unavailable.
const AMS2_PANEL_TRACTION: AnalysisTelemetryMetric = {
  source: "derived",
  confidence: "exact",
  display: "per-wheel",
  binding: { kind: "derived", derivation: "traction-v1", requires: ["motion.speed", "inputs.steer", "tires.wheel-rotation-speed"] },
};
const AMS2_PANEL_BALANCE: AnalysisTelemetryMetric = {
  source: "derived",
  confidence: "high",
  binding: { kind: "derived", derivation: "physical-balance-v1", requires: ["motion.speed", "motion.acceleration-x"] },
};

function panelModel(gameId: GameId): AnalysisTelemetryModel {
  const analysis = resolveAnalysisTelemetry(getGame(gameId));
  return gameId === "ams2"
    ? { ...analysis, traction: AMS2_PANEL_TRACTION, slipRatio: AMS2_PANEL_TRACTION, balance: AMS2_PANEL_BALANCE }
    : analysis;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function valueMetric(frame: SemanticMetricFrame, metric: AnalysisTelemetryMetric): WheelNumbers {
  if (metric.source === "unavailable" || metric.binding?.kind !== "value") return NO_WHEELS;
  return frame.states?.[metric.binding.semanticId] === "missing" ? NO_WHEELS : resolveWheelMetric(frame, metric.binding);
}

function slipRatioAvailable(frame: SemanticMetricFrame, gameId: GameId, metric: AnalysisTelemetryMetric): boolean {
  if (gameId === "ams2") return true;
  if (metric.source === "unavailable") return false;
  const raw = frame.values["tires.tire-slip-ratio"];
  const state = frame.states?.["tires.tire-slip-ratio"];
  return Array.isArray(raw) && raw.length >= 4 && raw.slice(0, 4).every(finite) && (state === undefined || state === "ok");
}

function gForce(frame: SemanticMetricFrame, metric: AnalysisTelemetryMetric, id: "motion.acceleration-x" | "motion.acceleration-z"): number | null {
  if (metric.source === "unavailable") return null;
  const value = frame.values[id];
  const state = frame.states?.[id];
  return finite(value) && (state === undefined || state === "ok") ? -value / G : null;
}

function resolveSuspensionBias(frame: SemanticMetricFrame, metric: AnalysisTelemetryMetric): FrameDynamics["suspensionBias"] {
  if (metric.source === "unavailable") return null;
  const [fl, fr, rl, rr] = resolveWheelMetric(frame, { kind: "value", semanticId: "suspension.norm-suspension-travel" });
  return fl == null || fr == null || rl == null || rr == null ? null : suspensionCompressionBias([fl, fr, rl, rr]);
}

function resolveFrame(frame: SemanticMetricFrame, gameId: GameId, model: AnalysisTelemetryModel): FrameDynamics {
  const wheelStates = resolveWheelStates(frame, model.traction);
  return {
    balance: resolveBalance(frame, model.balance),
    wheelStates,
    gripUse: resolveGripDemand(frame, model.gripDemand),
    slipRatio: slipRatioAvailable(frame, gameId, model.slipRatio)
      ? [wheelStates[0]?.slipRatio ?? null, wheelStates[1]?.slipRatio ?? null, wheelStates[2]?.slipRatio ?? null, wheelStates[3]?.slipRatio ?? null]
      : NO_WHEELS,
    slipAngle: valueMetric(frame, model.slipAngle),
    lateralSlip: valueMetric(frame, model.lateralSlip),
    lateralG: gForce(frame, model.gForce, "motion.acceleration-x"),
    longitudinalG: gForce(frame, model.gForce, "motion.acceleration-z"),
    suspensionBias: resolveSuspensionBias(frame, model.suspensionCompressionBias),
  };
}

/** The data panel's dynamics for one frame, without replay-only slip-angle estimates. */
export function frameDynamics(frame: SemanticMetricFrame, gameId: GameId): FrameDynamics {
  return resolveFrame(frame, gameId, panelModel(gameId));
}

interface MetricReader {
  key: EngineerDynamicsMetric;
  unit: string;
  source: EngineerDynamicsValue["source"];
  read: (frame: FrameDynamics) => number | null;
}

function hardestWorkedWheel(wheels: WheelNumbers): number | null {
  let result: number | null = null;
  for (const value of wheels) {
    if (value != null && (result == null || Math.abs(value) > Math.abs(result))) result = value;
  }
  return result;
}

function metricReaders(model: AnalysisTelemetryModel): MetricReader[] {
  const physicalAngle = model.slipAngle.source !== "unavailable" &&
    model.slipAngle.binding?.kind === "value" && model.slipAngle.binding.semanticId === "tires.tire-slip-angle";
  const readers: MetricReader[] = [];
  const add = (key: EngineerDynamicsMetric, metric: AnalysisTelemetryMetric, unit: string, read: MetricReader["read"]) => {
    if (metric.source !== "unavailable") {
      readers.push({ key, unit, source: metric.source === "direct" ? "direct" : metric.confidence, read });
    }
  };
  add("gripUse", model.gripDemand, "ratio", (frame) => hardestWorkedWheel(frame.gripUse));
  // The panel's slip ratio is computed from wheel states, so its source is the traction metric.
  if (model.slipRatio.source !== "unavailable") add("slipRatio", model.traction, "ratio", (frame) => hardestWorkedWheel(frame.slipRatio));
  add("slipAngle", model.slipAngle, physicalAngle ? "deg" : "ratio", (frame) => {
    const value = hardestWorkedWheel(frame.slipAngle);
    return value == null || !physicalAngle ? value : value * RAD_TO_DEG;
  });
  add("lateralSlip", model.lateralSlip, "ratio", (frame) => hardestWorkedWheel(frame.lateralSlip));
  add("lateralG", model.gForce, "g", (frame) => frame.lateralG);
  add("longitudinalG", model.gForce, "g", (frame) => frame.longitudinalG);
  add("suspensionBias", model.suspensionCompressionBias, "front share", (frame) => frame.suspensionBias?.front ?? null);
  return readers;
}

type EventKind = EngineerDynamics["events"][number]["kind"];

interface LapEvent {
  kind: EventKind;
  start: number;
  end: number;
}

interface LapRun {
  source: LiveDynamicsLap;
  seconds: number[];
  dynamics: FrameDynamics[];
  events: LapEvent[];
}

function spins(dynamics: readonly FrameDynamics[], seconds: readonly number[]): LapEvent[] {
  const events: LapEvent[] = [];
  let start = -1;
  let rotation = 0;
  const finish = (end: number) => {
    if (start >= 0 && rotation >= SPUN_ROTATION_RAD) events.push({ kind: "spin", start, end });
    start = -1;
    rotation = 0;
  };
  for (let i = 0; i < dynamics.length; i++) {
    const yawError = dynamics[i].balance?.yawError ?? 0;
    if (yawError <= CONTROL_LOSS_YAW_ERR || seconds[i] <= 0) {
      finish(i);
      continue;
    }
    if (start < 0) start = i;
    rotation += yawError * seconds[i];
  }
  finish(dynamics.length - 1);
  return events;
}

const onKerb = (packet: TelemetryPacket) =>
  packet.WheelOnRumbleStripFL > 0 || packet.WheelOnRumbleStripFR > 0 ||
  packet.WheelOnRumbleStripRL > 0 || packet.WheelOnRumbleStripRR > 0;

function suspensionRate(packet: TelemetryPacket, previous: TelemetryPacket, seconds: number): number {
  return Math.max(
    Math.abs(packet.SuspensionTravelMFL - previous.SuspensionTravelMFL),
    Math.abs(packet.SuspensionTravelMFR - previous.SuspensionTravelMFR),
    Math.abs(packet.SuspensionTravelMRL - previous.SuspensionTravelMRL),
    Math.abs(packet.SuspensionTravelMRR - previous.SuspensionTravelMRR),
  ) / seconds;
}

// Same limits as the lap-insight kerb detector, which cannot report individual strikes.
function kerbStrikes(packets: readonly TelemetryPacket[], seconds: readonly number[]): LapEvent[] {
  const run = new EventRun(2 / 60, 20 / 60);
  for (let i = 1; i < packets.length; i++) {
    run.feed(i, seconds[i], seconds[i - 1] > 0 && onKerb(packets[i]) && packets[i].Speed * 2.23694 >= 30 &&
      suspensionRate(packets[i], packets[i - 1], seconds[i - 1]) > 0.3);
  }
  run.finish();
  return run.events.map(([start, end]) => ({ kind: "kerb", start, end }));
}

const hasTrackSurface = (packets: readonly TelemetryPacket[]) =>
  packets.some((packet) => packet.iracing !== undefined && packet.iracing.playerTrackSurface > 0);

function offTrackRuns(packets: readonly TelemetryPacket[], seconds: readonly number[]): LapEvent[] {
  // iRacing's normalizer writes 0 (off track) when the channel is absent, so an all-zero lap proves nothing.
  if (!hasTrackSurface(packets)) return [];
  return groupEvents(packets.map((packet) => packet.iracing?.playerTrackSurface === 0), seconds, 0)
    .map(([start, end]) => ({ kind: "off-track", start, end }));
}

interface Corner {
  segment: NamedSegment;
  label: string;
  numbers: number[];
}

function lapCorners(segments: readonly NamedSegment[]): Corner[] {
  const corners = segments.filter((segment) => segment.type === "corner");
  const officiallyNumbered = corners.some((segment) => segment.number !== undefined);
  return corners.map((segment, index) => {
    if (segment.estimated) return { segment, numbers: [], label: segment.name };
    const official = turnNumbers(segment);
    const numbers = officiallyNumbered ? official : [index + 1];
    const unnamed = /^T?\??$/.test(segment.name.trim());
    return { segment, numbers, label: cornerPromptLabel(unnamed ? "" : segment.name, unnamed && numbers.length === 0 ? [index + 1] : unnamed ? numbers : official) };
  });
}

const wraps = (segment: NamedSegment) => segment.startFrac > segment.endFrac;
const beforeEnd = (fraction: number, segment: NamedSegment) => fraction < segment.endFrac || (segment.endFrac >= 1 && fraction <= 1);

function contains(segment: NamedSegment, fraction: number): boolean {
  return wraps(segment)
    ? fraction >= segment.startFrac || beforeEnd(fraction, segment)
    : fraction >= segment.startFrac && beforeEnd(fraction, segment);
}

const normalise = (text: string) => text.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]/gu, "");

function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const pairs = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const pair = a.slice(i, i + 2);
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }
  let shared = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const pair = b.slice(i, i + 2);
    const remaining = pairs.get(pair) ?? 0;
    if (remaining > 0) {
      shared++;
      pairs.set(pair, remaining - 1);
    }
  }
  return (2 * shared) / (a.length + b.length - 2);
}

function lastDrivenCorner(corners: readonly Corner[], laps: readonly LiveDynamicsLap[]): Corner | undefined {
  const fraction = laps.at(-1)?.lapFractions.findLast((value) => value != null);
  if (fraction == null) return undefined;
  const distanceSince = (corner: Corner) => contains(corner.segment, fraction) ? 0 : (fraction - corner.segment.endFrac + 1) % 1;
  return corners.reduce<Corner | undefined>((best, corner) => !best || distanceSince(corner) < distanceSince(best) ? corner : best, undefined);
}

function selectCorners(
  corners: readonly Corner[],
  section: string,
  laps: readonly LiveDynamicsLap[],
): { selected: readonly Corner[] } | { options: string[] } {
  const query = normalise(section);
  if (query === "lastcorner") {
    const corner = lastDrivenCorner(corners, laps);
    if (corner) return { selected: [corner] };
  }
  const numeric = /^(?:turn|corner|t)?(\d+)$/.exec(query);
  const turn = numeric ? Number(numeric[1]) : undefined;
  const names = (corner: Corner) => [corner.segment.name, corner.label, corner.segment.group ?? ""].map(normalise).filter(Boolean);

  let matches = corners.filter((corner) => names(corner).includes(query));
  if (matches.length === 0 && turn !== undefined) matches = corners.filter((corner) => corner.numbers.includes(turn));
  if (matches.length === 0 && turn === undefined && query.length >= 3) {
    matches = corners.filter((corner) => names(corner).some((name) => name.includes(query)));
  }
  const group = matches[0]?.segment.group;
  if (matches.length === 1 || (group !== undefined && matches.every((corner) => corner.segment.group === group))) return { selected: matches };

  const candidates = matches.length > 0 ? matches : corners;
  const distance = (corner: Corner) => turn === undefined
    ? -Math.max(0, ...names(corner).map((name) => similarity(query, name)))
    : Math.min(...corner.numbers.map((number) => Math.abs(number - turn)));
  const ranked = candidates.map((corner) => ({ label: corner.label, distance: distance(corner) })).sort((a, b) => a.distance - b.distance);
  return { options: [...new Set(ranked.map(({ label }) => label))].slice(0, MAX_OPTIONS) };
}

interface Sample {
  packet: TelemetryPacket;
  dynamics: FrameDynamics;
  seconds: number;
}

interface Pass {
  lap: number;
  usable: boolean;
  samples: Sample[];
}

function collectPass(run: LapRun, usable: boolean, includes: (fraction: number) => boolean): Pass {
  const { packets, lapFractions, lap } = run.source;
  const samples: Sample[] = [];
  const included = (index: number) => {
    const fraction = lapFractions[index];
    return fraction != null && includes(fraction);
  };
  for (let i = 0; i < packets.length; i++) {
    if (included(i)) samples.push({ packet: packets[i], dynamics: run.dynamics[i], seconds: run.seconds[i] });
  }
  const disturbed = run.events.some(({ start, end }) => {
    for (let i = start; i <= end; i++) if (included(i)) return true;
    return false;
  });
  return { lap, usable: usable && !disturbed, samples };
}

function joinPasses(before: Pass, after: Pass): Pass {
  const last = before.samples.at(-1);
  const first = after.samples[0];
  if (!last || !first) return last ? before : { ...after, lap: before.lap };
  const [seconds] = eventDurations([last.packet, first.packet]);
  return {
    lap: before.lap,
    usable: before.usable && after.usable,
    samples: [...before.samples.slice(0, -1), { ...last, seconds }, ...after.samples],
  };
}

function cornerPasses(corner: Corner, runs: readonly LapRun[], usable: (run: LapRun) => boolean): Pass[] {
  const { segment } = corner;
  if (!wraps(segment)) return runs.map((run) => collectPass(run, usable(run), (fraction) => contains(segment, fraction)));
  const passes: Pass[] = [];
  let open: Pass | undefined;
  let previous: LapRun | undefined;
  for (const run of runs) {
    const afterLine = collectPass(run, usable(run), (fraction) => fraction < segment.startFrac && beforeEnd(fraction, segment));
    const continues = open && previous?.source.complete && previous.source.lap + 1 === run.source.lap;
    if (open && continues) passes.push(joinPasses(open, afterLine));
    else {
      if (open) passes.push(open);
      passes.push(afterLine);
    }
    open = collectPass(run, usable(run), (fraction) => fraction >= segment.startFrac);
    previous = run;
  }
  if (open) passes.push(open);
  return passes;
}

function phaseRanges(samples: readonly Sample[]): Record<EngineerCornerPhase, [number, number]> {
  let entryEnd = 0;
  let coasted = false;
  for (let i = 0; i < samples.length; i++) {
    const { Brake, Accel } = samples[i].packet;
    if (Brake >= BRAKE_RELEASED) {
      entryEnd = samples.findIndex((sample, index) => index > i && sample.packet.Brake < BRAKE_RELEASED);
      if (entryEnd < 0) entryEnd = samples.length;
      break;
    }
    // Coasting then throttle means the corner was taken without braking; later braking belongs to the next one.
    if (Accel <= THROTTLE_APPLIED) coasted = true;
    else if (coasted) break;
  }
  let middleEnd = entryEnd;
  while (middleEnd < samples.length && samples[middleEnd].packet.Accel <= THROTTLE_APPLIED) middleEnd++;
  return { entry: [0, entryEnd], middle: [entryEnd, middleEnd], exit: [middleEnd, samples.length] };
}

interface MetricTotal {
  min: number;
  max: number;
  sum: number;
  seconds: number;
}

class PhaseTotals {
  private corneringSeconds = 0;
  private understeerSeconds = 0;
  private oversteerSeconds = 0;
  private severitySeconds = 0;
  private lockups: number | null = null;
  private wheelspins: number | null = null;
  private readonly laps = new Set<number>();
  private readonly understeerLaps = new Set<number>();
  private readonly oversteerLaps = new Set<number>();
  private readonly metrics = new Map<EngineerDynamicsMetric, MetricTotal>();

  addSamples(lap: number, samples: readonly Sample[], readers: readonly MetricReader[]): void {
    for (const { packet, dynamics, seconds } of samples) {
      if (seconds <= 0) continue;
      this.laps.add(lap);
      this.addBalance(packet, dynamics.balance, seconds);
      if (dynamics.wheelStates.some((state) => state != null)) {
        this.lockups ??= 0;
        this.wheelspins ??= 0;
      }
      for (const reader of readers) this.addMetric(reader, dynamics, seconds);
    }
    const seconds = samples.map((sample) => sample.seconds);
    const sustained = (state: SteerBalance["state"]) => groupEvents(
      samples.map((sample) => isCornering(sample.packet) && sample.dynamics.balance?.state === state),
      seconds,
      10 / 60,
      20 / 60,
    ).length > 0;
    if (sustained("understeer")) this.understeerLaps.add(lap);
    if (sustained("oversteer")) this.oversteerLaps.add(lap);
  }

  addEpisode(kind: "lockup" | "spin"): void {
    if (kind === "lockup") this.lockups = (this.lockups ?? 0) + 1;
    else this.wheelspins = (this.wheelspins ?? 0) + 1;
  }

  get measured(): boolean {
    return this.laps.size > 0;
  }

  /** Severity-weighted share of cornering time spent in the dominant imbalance. */
  get imbalance(): number {
    if (this.corneringSeconds === 0) return 0;
    return (Math.max(this.understeerSeconds, this.oversteerSeconds) / this.corneringSeconds) * (this.severity ?? 0);
  }

  result(section: string, phase: EngineerCornerPhase, readers: readonly MetricReader[]): EngineerCornerDynamics {
    const share = (seconds: number) => this.corneringSeconds > 0 ? seconds / this.corneringSeconds : null;
    const metrics: EngineerCornerDynamics["metrics"] = {
      gripUse: null, slipRatio: null, slipAngle: null, lateralSlip: null, lateralG: null, longitudinalG: null, suspensionBias: null,
    };
    for (const { key, unit, source } of readers) {
      const total = this.metrics.get(key);
      if (total) metrics[key] = { min: total.min, mean: total.sum / total.seconds, max: total.max, unit, source };
    }
    return {
      section,
      phase,
      lapsMeasured: this.laps.size,
      lapsWithImbalance: (this.oversteerSeconds > this.understeerSeconds ? this.oversteerLaps : this.understeerLaps).size,
      understeerShare: share(this.understeerSeconds),
      oversteerShare: share(this.oversteerSeconds),
      severity: this.severity,
      lockups: this.lockups,
      wheelspins: this.wheelspins,
      metrics,
    };
  }

  private get severity(): number | null {
    if (this.corneringSeconds === 0) return null;
    const imbalanced = this.understeerSeconds + this.oversteerSeconds;
    return imbalanced > 0 ? this.severitySeconds / imbalanced : 0;
  }

  private addBalance(packet: TelemetryPacket, balance: SteerBalance | null, seconds: number): void {
    if (!balance || !isCornering(packet)) return;
    this.corneringSeconds += seconds;
    if (balance.state === "neutral") return;
    if (balance.state === "understeer") this.understeerSeconds += seconds;
    else this.oversteerSeconds += seconds;
    this.severitySeconds += balance.severity * seconds;
  }

  private addMetric(reader: MetricReader, dynamics: FrameDynamics, seconds: number): void {
    const value = reader.read(dynamics);
    if (value == null) return;
    const total = this.metrics.get(reader.key);
    if (!total) {
      this.metrics.set(reader.key, { min: value, max: value, sum: value * seconds, seconds });
      return;
    }
    total.min = Math.min(total.min, value);
    total.max = Math.max(total.max, value);
    total.sum += value * seconds;
    total.seconds += seconds;
  }
}

/** Starts of distinct episodes, using the lap-insight lockup and wheelspin timing. */
function wheelEpisodes(samples: readonly Sample[], state: "lockup" | "spin"): number[] {
  return groupEvents(
    samples.map((sample) => sample.dynamics.wheelStates.some((wheel) => wheel?.state === state)),
    samples.map((sample) => sample.seconds),
    5 / 60,
    0.25,
  ).map(([start]) => start);
}

function summariseCorner(corner: Corner, passes: readonly Pass[], readers: readonly MetricReader[]): { imbalance: number; phases: EngineerCornerDynamics[] } {
  const totals = { entry: new PhaseTotals(), middle: new PhaseTotals(), exit: new PhaseTotals() };
  for (const { lap, usable, samples } of passes) {
    if (!usable || samples.length === 0) continue;
    const ranges = phaseRanges(samples);
    for (const phase of PHASES) totals[phase].addSamples(lap, samples.slice(...ranges[phase]), readers);
    for (const state of ["lockup", "spin"] as const) {
      for (const start of wheelEpisodes(samples, state)) {
        const phase = PHASES.find((candidate) => start < ranges[candidate][1]);
        if (phase) totals[phase].addEpisode(state);
      }
    }
  }
  const measured = PHASES.filter((phase) => totals[phase].measured);
  return {
    imbalance: Math.max(0, ...measured.map((phase) => totals[phase].imbalance)),
    phases: measured.map((phase) => totals[phase].result(corner.label, phase, readers)),
  };
}

function cornerEvents(runs: readonly LapRun[], corners: readonly Corner[]): EngineerDynamics["events"] {
  const events = new Map<string, EngineerDynamics["events"][number]>();
  for (const { source, events: lapEvents } of runs) {
    for (const { kind, start, end } of lapEvents) {
      for (let i = start; i <= end; i++) {
        const fraction = source.lapFractions[i];
        const corner = fraction == null ? undefined : corners.find(({ segment }) => contains(segment, fraction));
        if (!corner) continue;
        events.set(`${source.lap}:${corner.label}:${kind}`, { lap: source.lap, section: corner.label, kind });
        break;
      }
    }
  }
  return [...events.values()];
}

function describeLimitations(runs: readonly LapRun[], usableLaps: number): string[] {
  const limitations: string[] = [];
  if (usableLaps < 2) limitations.push("Fewer than two valid laps: describe this as a single event, not a pattern.");
  let resolved = false;
  let slipSeen = false;
  let kerbSeen = false;
  let surfaceSeen = false;
  for (const { source, dynamics } of runs) {
    for (const { balance } of dynamics) {
      if (!balance) continue;
      resolved = true;
      slipSeen ||= balance.slipAvailable;
    }
    kerbSeen ||= source.packets.some(onKerb);
    surfaceSeen ||= hasTrackSurface(source.packets);
  }
  if (!resolved) limitations.push("Understeer and oversteer are unavailable from this telemetry.");
  else if (!slipSeen) limitations.push("Balance uses yaw rate only because tyre slip angle is unavailable.");
  if (!kerbSeen) limitations.push("No kerb contact signal was seen, so kerb strikes are not identified.");
  if (!surfaceSeen) limitations.push("Off-track moments cannot be identified from this telemetry.");
  return limitations;
}

function analyseLap(source: LiveDynamicsLap, input: CornerDynamicsInput, model: AnalysisTelemetryModel): LapRun {
  const seconds = eventDurations(source.packets);
  const dynamics = source.packets.map((packet) => resolveFrame(input.readFrame(packet), input.gameId, model));
  return {
    source,
    seconds,
    dynamics,
    events: [...spins(dynamics, seconds), ...kerbStrikes(source.packets, seconds), ...offTrackRuns(source.packets, seconds)],
  };
}

/** Balance, slip, grip and load by corner phase, from the data panel's own resolvers. */
export function summariseCornerDynamics(input: CornerDynamicsInput): EngineerToolResult<EngineerDynamics> {
  const model = panelModel(input.gameId);
  const readers = metricReaders(model);
  if (readers.length === 0 && model.balance.source === "unavailable" && model.traction.source === "unavailable") {
    return { status: "unavailable", reason: "This game does not provide car dynamics telemetry." };
  }
  const corners = lapCorners(input.segments);
  if (corners.length === 0) return { status: "unavailable", reason: "No corner positions are available for this track." };
  const laps = input.laps.filter((lap) => lap.packets.length > 0).sort((a, b) => a.lap - b.lap);
  if (laps.length === 0) return { status: "unavailable", reason: "No lap telemetry is available." };

  const section = input.section?.trim();
  const selection = section ? selectCorners(corners, section, laps) : { selected: corners };
  if ("options" in selection) return { status: "ambiguous", options: selection.options };
  const { selected } = selection;

  const runs = laps.map((lap) => analyseLap(lap, input, model));
  const usable = (run: LapRun) => run.source.valid || runs.length === 1;
  const summaries = selected.map((corner) => summariseCorner(corner, cornerPasses(corner, runs, usable), readers));
  const shown = section ? summaries : summaries.sort((a, b) => b.imbalance - a.imbalance).slice(0, MAX_CORNERS);
  const data: EngineerDynamics = {
    corners: shown.flatMap(({ phases }) => phases),
    events: cornerEvents(runs, selected),
  };
  if (data.corners.length === 0 && data.events.length === 0) {
    return { status: "unavailable", reason: "No valid telemetry covers the requested corner." };
  }
  return {
    status: "ok",
    asOfLap: laps.at(-1)?.lap ?? null,
    limitations: describeLimitations(runs, runs.filter(usable).length),
    data,
  };
}
