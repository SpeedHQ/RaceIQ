import type { VehicleLimits } from "@raceiq/shared/racing/tracks/racing-line";
import type { GameId } from "@raceiq/shared/games/ids";
import { getTelemetryVariable } from "@raceiq/shared/telemetry/catalog/query";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { calibratedWheelStates } from "./physics/vehicle";

/**
 * The car's grip and power limits as demonstrated in the driver's own laps,
 * binned by speed so aero load and power fall-off show up.
 *
 * A bin value is `saturated` when it comes from samples where the tyres were
 * past their peak (lateral slip beyond the knee of the slip/accel curve, a
 * locked wheel or a fully pressed pedal into ABS). Games that report no slip
 * at all fall back to the friction circle: lateral- or braking-dominant samples
 * in the top decile of the bin's combined acceleration. Those samples sit on the real
 * limit. Otherwise it is `demonstrated`: the most the driver used, which is a
 * lower bound on what the car can do.
 */
type GripSource = "saturated" | "demonstrated";

export interface GripBin {
  /** Bin centre in m/s. */
  speed: number;
  samples: number;
  /** Peak lateral acceleration, m/s². */
  lateral?: number;
  lateralSource?: GripSource;
  /** Peak deceleration, m/s², positive. */
  braking?: number;
  brakingSource?: GripSource;
  /** Full-throttle acceleration limit, m/s². Power-limited, so always demonstrated. */
  drive?: number;
  /** Peak combined (friction-circle radius) acceleration, m/s². */
  combined?: number;
}

// fallow-ignore-next-line unused-type -- declaration emit names this type in the inferred type of fitBasisEnvelope in backend-core
export interface GripEnvelope {
  binWidth: number;
  bins: GripBin[];
  /** Lateral slip angle (degrees) past which lateral acceleration stops rising; undefined when slip angles are not reported. */
  lateralSlipKnee?: number;
  topSpeed: number;
}

const BIN_WIDTH = 5;
const MIN_SAMPLES = 12;
const PEDAL_FULL_SCALE = 255;
const PEDAL_SATURATED = 0.9 * PEDAL_FULL_SCALE;
const PEDAL_OFF = 5;
const RAD_TO_DEG = 180 / Math.PI;
const MEDIAN_WINDOW = 5;
const IQR_FENCE = 3;
const SATURATED_RATIO = 1;
const FRICTION_CIRCLE_EDGE = 0.9;

export interface GripLapInput {
  packets: readonly TelemetryPacket[];
  /** exclude[i] = 1 ignores frame i. */
  exclude?: Uint8Array;
}

type SlipAngleSemantic = "radians" | "ratio" | "none";

function slipAngleSemantic(gameId: GameId): SlipAngleSemantic {
  if (getTelemetryVariable("tires.tire-slip-angle").games[gameId]?.kind !== "unavailable") return "radians";
  if (getTelemetryVariable("tires.normalized-tire-slip-angle").games[gameId]?.kind !== "unavailable") return "ratio";
  return "none";
}

function hasCombinedSlip(gameId: GameId): boolean {
  return getTelemetryVariable("tires.tire-combined-slip").games[gameId]?.kind !== "unavailable";
}

function quantileSorted(sorted: readonly number[], q: number): number {
  return sorted[Math.floor(q * (sorted.length - 1))];
}

function quantile(values: readonly number[], q: number): number | undefined {
  if (values.length < MIN_SAMPLES) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const q1 = quantileSorted(sorted, 0.25);
  const q3 = quantileSorted(sorted, 0.75);
  const fence = IQR_FENCE * (q3 - q1);
  let end = sorted.length;
  while (end > 0 && sorted[end - 1] > q3 + fence) end--;
  let start = 0;
  while (start < end && sorted[start] < q1 - fence) start++;
  if (end - start < MIN_SAMPLES) return undefined;
  return quantileSorted(sorted.slice(start, end), q);
}

function medianFiltered(values: readonly number[]): Float64Array {
  const out = new Float64Array(values.length);
  const half = Math.floor(MEDIAN_WINDOW / 2);
  const window: number[] = [];
  for (let i = 0; i < values.length; i++) {
    window.length = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(values.length - 1, i + half); j++) {
      const v = values[j];
      if (Number.isFinite(v)) window.push(v);
    }
    window.sort((a, b) => a - b);
    out[i] = window.length === 0 ? Number.NaN : window[Math.floor(window.length / 2)];
  }
  return out;
}

function axleSlip(p: TelemetryPacket) {
  const front = (Math.abs(p.TireSlipAngleFL) + Math.abs(p.TireSlipAngleFR)) / 2;
  const rear = (Math.abs(p.TireSlipAngleRL) + Math.abs(p.TireSlipAngleRR)) / 2;
  return Math.max(front, rear);
}

function maxCombinedSlip(p: TelemetryPacket) {
  return Math.max(Math.abs(p.TireCombinedSlipFL), Math.abs(p.TireCombinedSlipFR), Math.abs(p.TireCombinedSlipRL), Math.abs(p.TireCombinedSlipRR));
}

/**
 * Slip angle (degrees) where median |a_y| first reaches 95% of its plateau.
 * Data-driven so it adapts to tyre compound and game.
 */
function lateralKnee(samples: readonly { slipDegrees: number; lateral: number }[]): number | undefined {
  const bySlip: number[][] = [];
  for (const s of samples) (bySlip[Math.min(15, Math.floor(s.slipDegrees))] ??= []).push(s.lateral);
  const medians = bySlip.map((values) => {
    if (values.length < MIN_SAMPLES) return undefined;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(0.5 * (sorted.length - 1))];
  });
  const plateau = Math.max(0, ...medians.filter((m): m is number => m !== undefined));
  if (!(plateau > 0)) return undefined;
  const knee = medians.findIndex((m) => m !== undefined && m >= 0.95 * plateau);
  return knee > 0 ? knee : undefined;
}

interface Frame {
  speed: number;
  lateral: number;
  longitudinal: number;
  slip: number;
  combined: number;
  brake: number;
  accel: number;
  locked: boolean;
}

function lapFrames(lap: GripLapInput, angle: SlipAngleSemantic, combinedAvailable: boolean): (Frame | undefined)[] {
  const { packets, exclude } = lap;
  const lateral = medianFiltered(packets.map((p) => p.AccelerationX));
  const longitudinal = medianFiltered(packets.map((p) => p.AccelerationZ));
  const wheels = calibratedWheelStates([...packets]);
  return packets.map((p, i) => {
    if (exclude?.[i] === 1 || !(p.Speed >= 5) || !Number.isFinite(lateral[i]) || !Number.isFinite(longitudinal[i])) return undefined;
    const w = wheels[i];
    return {
      speed: p.Speed,
      lateral: Math.abs(lateral[i]),
      longitudinal: longitudinal[i],
      slip: angle === "none" ? Number.NaN : axleSlip(p),
      combined: combinedAvailable ? maxCombinedSlip(p) : Number.NaN,
      brake: p.Brake,
      accel: p.Accel,
      locked: !!w && [w.fl, w.fr, w.rl, w.rr].some((s) => s.state === "lockup"),
    };
  });
}

interface Pool {
  lateral: number[];
  lateralSaturated: number[];
  braking: number[];
  brakingSaturated: number[];
  drive: (number[] | undefined)[];
  combined: number[];
  frictionCircle: { lateral: number; longitudinal: number; combined: number }[];
}

function emptyPool(): Pool {
  return { lateral: [], lateralSaturated: [], braking: [], brakingSaturated: [], drive: [], combined: [], frictionCircle: [] };
}

function kneeFromFrames(framesByLap: readonly (Frame | undefined)[][], angle: SlipAngleSemantic): number | undefined {
  if (angle !== "radians") return undefined;
  const samples: { slipDegrees: number; lateral: number }[] = [];
  for (const frames of framesByLap) {
    for (const f of frames) {
      if (f && f.speed >= 15 && f.slip > 0) samples.push({ slipDegrees: f.slip * RAD_TO_DEG, lateral: f.lateral });
    }
  }
  return lateralKnee(samples);
}

function isSlipSaturated(f: Frame, angle: SlipAngleSemantic, knee: number | undefined): boolean {
  if (angle === "radians") return knee !== undefined && f.slip * RAD_TO_DEG >= knee;
  return angle === "ratio" && f.slip >= SATURATED_RATIO;
}

function isLateralSaturated(f: Frame, angle: SlipAngleSemantic, knee: number | undefined): boolean {
  const combinedSaturated = f.combined >= SATURATED_RATIO;
  return isSlipSaturated(f, angle, knee) || (combinedSaturated && f.lateral > Math.abs(f.longitudinal));
}

function isBrakingSaturated(f: Frame): boolean {
  const combinedSaturated = f.combined >= SATURATED_RATIO;
  return f.brake >= PEDAL_SATURATED || f.locked || (combinedSaturated && Math.abs(f.longitudinal) >= f.lateral);
}

function isBraking(f: Frame): boolean {
  return f.brake > 0.1 * PEDAL_FULL_SCALE && f.longitudinal < 0;
}

function isFullThrottle(f: Frame): boolean {
  return f.accel >= PEDAL_SATURATED && f.brake <= PEDAL_OFF;
}

function pushWhen(values: number[], condition: boolean, value: number) {
  if (condition) values.push(value);
}

function addFrameToPool(pool: Pool, lapIndex: number, f: Frame, angle: SlipAngleSemantic, knee: number | undefined, frictionCircleOnly: boolean) {
  const combinedG = Math.hypot(f.lateral, f.longitudinal);
  const braking = isBraking(f);
  pool.lateral.push(f.lateral);
  pool.combined.push(combinedG);
  if (frictionCircleOnly) pool.frictionCircle.push({ lateral: f.lateral, longitudinal: f.longitudinal, combined: combinedG });
  pushWhen(pool.lateralSaturated, isLateralSaturated(f, angle, knee), f.lateral);
  pushWhen(pool.braking, braking, -f.longitudinal);
  pushWhen(pool.brakingSaturated, braking && isBrakingSaturated(f), -f.longitudinal);
  if (isFullThrottle(f)) {
    const lapDrive = pool.drive[lapIndex];
    if (lapDrive) lapDrive.push(f.longitudinal);
    else pool.drive[lapIndex] = [f.longitudinal];
  }
}

function addFrictionCircleSaturation(pool: Pool) {
  const edge = quantile(pool.combined, FRICTION_CIRCLE_EDGE);
  if (edge === undefined) return;
  for (const sample of pool.frictionCircle) {
    if (sample.combined < edge) continue;
    if (sample.lateral > Math.abs(sample.longitudinal)) pool.lateralSaturated.push(sample.lateral);
    else if (sample.longitudinal < 0) pool.brakingSaturated.push(-sample.longitudinal);
  }
}

function driveLimit(pool: Pool): number | undefined {
  const perLap: number[] = [];
  for (const samples of pool.drive) {
    if (!samples) continue;
    const median = quantile(samples, 0.5);
    if (median !== undefined) perLap.push(median);
  }
  if (perLap.length === 1) return perLap[0];
  if (perLap.length > 1) {
    perLap.sort((a, b) => a - b);
    return perLap[perLap.length - 2];
  }
  const pooled: number[] = [];
  for (const samples of pool.drive) if (samples) for (const value of samples) pooled.push(value);
  return quantile(pooled, 0.5);
}

function peakWithSource(saturatedValues: readonly number[], allValues: readonly number[]): { value?: number; source?: GripSource } {
  const saturated = quantile(saturatedValues, 0.9);
  if (saturated !== undefined) return { value: saturated, source: "saturated" };
  const value = quantile(allValues, 0.98);
  return value === undefined ? {} : { value, source: "demonstrated" };
}

function binFromPool(pool: Pool, index: number): GripBin {
  const lateral = peakWithSource(pool.lateralSaturated, pool.lateral);
  const braking = peakWithSource(pool.brakingSaturated, pool.braking);
  const bin: GripBin = { speed: (index + 0.5) * BIN_WIDTH, samples: pool.lateral.length };
  bin.lateral = lateral.value;
  if (lateral.source) bin.lateralSource = lateral.source;
  bin.braking = braking.value;
  if (braking.source) bin.brakingSource = braking.source;
  bin.drive = driveLimit(pool);
  bin.combined = quantile(pool.combined, 0.98);
  return bin;
}

/**
 * Fits the envelope from the driver's laps. Slip is read per semantic: radians
 * for `tires.tire-slip-angle`, a saturating ratio for
 * `tires.normalized-tire-slip-angle` and `tires.tire-combined-slip`.
 */
export function fitGripEnvelope(laps: readonly GripLapInput[], gameId: GameId): GripEnvelope {
  const angle = slipAngleSemantic(gameId);
  const combinedAvailable = hasCombinedSlip(gameId);
  const frictionCircleOnly = angle === "none" && !combinedAvailable;
  const framesByLap = laps.map((lap) => lapFrames(lap, angle, combinedAvailable));
  const knee = kneeFromFrames(framesByLap, angle);

  const pools: Pool[] = [];
  let topSpeed = 0;
  for (const [lapIndex, frames] of framesByLap.entries()) {
    for (const f of frames) {
      if (!f) continue;
      topSpeed = Math.max(topSpeed, f.speed);
      const pool = (pools[Math.floor(f.speed / BIN_WIDTH)] ??= emptyPool());
      addFrameToPool(pool, lapIndex, f, angle, knee, frictionCircleOnly);
    }
  }

  const bins: GripBin[] = [];
  pools.forEach((pool, index) => {
    if (frictionCircleOnly) addFrictionCircleSaturation(pool);
    bins.push(binFromPool(pool, index));
  });
  return { binWidth: BIN_WIDTH, bins, lateralSlipKnee: knee, topSpeed };
}

type EnvelopeInsufficiency = "no-saturated-lateral" | "no-saturated-braking" | "no-drive";

export function envelopeInsufficiency(envelope: GripEnvelope): EnvelopeInsufficiency | null {
  const { bins } = envelope;
  if (!bins.some((bin) => bin.lateralSource === "saturated" && bin.lateral !== undefined)) return "no-saturated-lateral";
  if (!bins.some((bin) => bin.brakingSource === "saturated" && bin.braking !== undefined)) return "no-saturated-braking";
  if (!bins.some((bin) => bin.drive !== undefined)) return "no-drive";
  return null;
}

/**
 * Piecewise-linear lookup over bin centres. Speeds outside the explored range
 * clamp to the nearest explored bin: no extrapolated aero gain, no invented grip.
 */
function curve(bins: readonly GripBin[], pick: (bin: GripBin) => number | undefined) {
  const knots = bins.flatMap((bin) => {
    const value = pick(bin);
    return value !== undefined && value > 0 ? [{ speed: bin.speed, value }] : [];
  });
  if (knots.length === 0) return undefined;
  return (speed: number) => {
    if (speed <= knots[0].speed) return knots[0].value;
    for (let i = 1; i < knots.length; i++) {
      if (speed <= knots[i].speed) {
        const t = (speed - knots[i - 1].speed) / (knots[i].speed - knots[i - 1].speed);
        return knots[i - 1].value + t * (knots[i].value - knots[i - 1].value);
      }
    }
    return knots[knots.length - 1].value;
  };
}

/**
 * Grip limit at speed: the saturated curve, raised wherever the driver
 * demonstrably exceeded it. Demonstrated-only bins never lower the limit; a bin
 * where the driver barely cornered says nothing about the car.
 */
function gripCurve(bins: readonly GripBin[], pick: (bin: GripBin) => number | undefined, source: (bin: GripBin) => GripSource | undefined) {
  const saturated = curve(bins, (bin) => (source(bin) === "saturated" ? pick(bin) : undefined));
  const demonstrated = curve(bins, pick);
  if (!saturated || !demonstrated) return undefined;
  return (speed: number) => Math.max(saturated(speed), demonstrated(speed));
}

export function envelopeLimits(envelope: GripEnvelope): VehicleLimits | undefined {
  const lateral = gripCurve(envelope.bins, (bin) => bin.lateral, (bin) => bin.lateralSource);
  const braking = gripCurve(envelope.bins, (bin) => bin.braking, (bin) => bin.brakingSource);
  const drive = curve(envelope.bins, (bin) => bin.drive);
  if (!lateral || !braking || !drive) return undefined;
  const topSpeed = envelope.topSpeed;
  // Above the fastest speed reached, drive force is unknown; stop accelerating
  // there so the profile never claims speed the car did not show.
  return { lateral, braking, drive: (speed) => (speed >= topSpeed ? 0 : drive(speed)), topSpeed };
}
