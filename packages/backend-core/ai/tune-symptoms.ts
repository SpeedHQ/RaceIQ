/**
 * telemetryToSymptoms — deterministic pass 1 of the auto-tune pipeline.
 *
 * Turns a stint's raw telemetry (+ detected corners) into a compact,
 * human-readable symptom report: per-corner entry/mid/exit balance,
 * brake lockup, suspension bottoming, and (ACC only) tyre pressure/temp
 * deltas. This is the *evidence* the tune-intent LLM reasons over — no
 * setup knowledge lives here, only physics-derived observations.
 */
import type { GameId } from "@raceiq/shared/games/ids";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import type { TuneIssueKind } from "@raceiq/shared/racing/tuning/issues";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { Corner } from "../lap-analysis/corners";
import { mean } from "./mean";
import { type TireCorner, tireTempSymptoms } from "./tune-tire-symptoms";
import { damperSymptoms } from "./tune-damper-symptoms";
import { weightTransferSymptoms, cornerWeightTransfer } from "./tune-weight-transfer";

type TireTempSymptoms = NonNullable<ReturnType<typeof tireTempSymptoms>>;
type DamperSymptoms = NonNullable<ReturnType<typeof damperSymptoms>>;
type CornerLoad = ReturnType<typeof cornerWeightTransfer>;
type WeightTransferSymptoms = NonNullable<ReturnType<typeof weightTransferSymptoms>>;

export type Balance = "oversteer" | "understeer" | "neutral";
export type Phase = "entry" | "mid" | "exit";
export type SpeedBand = "slow" | "medium" | "fast";

export interface PhaseSymptom {
  phase: Phase;
  balance: Balance;
  /** front-minus-rear mean |slip angle| (rad); +ve = understeer. */
  balanceMagnitude: number;
  brakeLockup: boolean;
  /** Wheels past the lockup limit while braking; absent without a lockup. */
  lockupWheels?: TireCorner[];
  /** Exit phase only: a rear wheel spinning up under throttle. */
  wheelspin?: boolean;
  bottoming: boolean;
}

export interface CornerSymptom {
  index: number;
  label: string;
  /** Corner mid-point as a fraction of lap distance (0-1), for sector bucketing
   *  and track-map placement. Undefined when lap distance can't be derived. */
  distanceFrac?: number;
  /** Apex speed (km/h), measured on this lap when the corner carries none. */
  minSpeedKph?: number;
  /** Slow/medium/fast band derived from minSpeedKph. Drives band-specific
   *  rules in tune-recommend.ts; undefined when apex speed is unknown. */
  speedBand?: SpeedBand;
  phases: PhaseSymptom[];
  /** Per-corner weight-transfer read (lateral load-transfer distribution).
   *  Undefined when the wheelLoad channel is absent for this game. */
  load?: CornerLoad;
}

export interface TyreDeltas {
  FL: number;
  FR: number;
  RL: number;
  RR: number;
}

// fallow-ignore-next-line unused-type -- declaration files name this type
export interface EnergySymptoms {
  startFraction: number;
  endFraction: number;
  /** Start minus end, so negative when energy was added during the lap. */
  usedFraction: number;
}

export interface TuneSymptoms {
  corners: CornerSymptom[];
  aggregate: {
    balance: Balance;
    understeerCorners: string[];
    oversteerCorners: string[];
    lockupCorners: string[];
    bottomingCorners: string[];
    /** psi delta vs the mid of the ACC target window; null when unavailable. */
    tyrePressure: TyreDeltas | null;
    /** Per-tyre thermal profile (camber/pressure/thermal reads); null when the
     *  acc-family temp channels are absent (older games / legacy laps). */
    tyreTemp: TireTempSymptoms | null;
    /** Per-corner damper profile (travel usage + shaft-velocity reads); null
     *  when the suspension-travel channel is flat/absent. */
    damper: DamperSymptoms | null;
    /** Stint-level weight-transfer read (LLTD, static bias, dive, g envelope);
     *  load-derived fields null when the wheelLoad channel is absent. */
    weightTransfer: WeightTransferSymptoms | null;
    /** Virtual energy over the lap; null when the car has none. */
    energy?: EnergySymptoms | null;
  };
}

// Balance is called only when |front-rear| exceeds this many radians (~1.15°).
// Exported so the live-tuning issue detectors (packages/backend-core/ai/tune-issues.ts) reuse
// the exact same thresholds instead of drifting out of sync.
export const BALANCE_THRESHOLD = 0.02;
// Slip ratio magnitude while braking that counts as a locked wheel.
export const LOCKUP_SLIP = 0.15;
// A driven wheel past this slip ratio under throttle is spinning.
const WHEELSPIN_SLIP = 0.15;
// Forza scales slip so that 1 is the loss of grip.
const NORMALIZED_WHEELSPIN_SLIP = 1;
const WHEELSPIN_FRAMES = 3;
// Throttle input (0..1) treated as "on the power".
export const THROTTLE_ON = 0.5;
// Brake input (0..1) treated as "braking".
export const BRAKE_ON = 0.2;
// Normalised suspension travel treated as bottomed-out.
export const BOTTOM_TRAVEL = 0.95;
// Nominal ACC hot-pressure target window mid (psi).
export const ACC_PRESSURE_TARGET = 27.5;
const SLOW_CORNER_KPH = 100;
const FAST_CORNER_KPH = 160;

/** Bucket an apex speed into slow/medium/fast; undefined when speed unknown. */
export function classifySpeedBand(minSpeedKph?: number): SpeedBand | undefined {
  if (minSpeedKph == null || !Number.isFinite(minSpeedKph)) return undefined;
  if (minSpeedKph < SLOW_CORNER_KPH) return "slow";
  if (minSpeedKph > FAST_CORNER_KPH) return "fast";
  return "medium";
}

/** Brake as 0..1; every parser writes the pedal as 0..255. */
export function brakeFrac(p: TelemetryPacket): number {
  return (p.Brake ?? 0) / 255;
}

/** Throttle as 0..1; every parser writes the pedal as 0..255. */
export function throttleFrac(p: TelemetryPacket): number {
  return (p.Accel ?? 0) / 255;
}

/** Whether a game's slip is a fraction of the tire's peak instead of radians. */
export function hasNormalizedSlip(gameId: GameId): boolean {
  const { slipAngle } = resolveAnalysisTelemetry(tryGetGame(gameId));
  return slipAngle.source !== "unavailable" && slipAngle.binding?.kind === "value"
    && slipAngle.binding.semanticId === "tires.normalized-tire-slip-angle";
}

/** Slip ratio that counts as wheelspin; null when the game sends no slip ratio. */
export function wheelspinLimit(gameId: GameId): number | null {
  if (resolveAnalysisTelemetry(tryGetGame(gameId)).slipRatio.source !== "direct") return null;
  return hasNormalizedSlip(gameId) ? NORMALIZED_WHEELSPIN_SLIP : WHEELSPIN_SLIP;
}

const WHEELS: readonly TireCorner[] = ["FL", "FR", "RL", "RR"];
export const SLIP_RATIO = {
  FL: "TireSlipRatioFL", FR: "TireSlipRatioFR", RL: "TireSlipRatioRL", RR: "TireSlipRatioRR",
} as const satisfies Record<TireCorner, keyof TelemetryPacket>;

export function lockedWheels(p: TelemetryPacket): TireCorner[] {
  if (brakeFrac(p) <= BRAKE_ON) return [];
  return WHEELS.filter((wheel) => Math.abs(p[SLIP_RATIO[wheel]]) > LOCKUP_SLIP);
}

/** Magnitude, because the sign of driven slip is not confirmed for every game; throttle already rules out locking. */
function hasWheelspin(frames: readonly TelemetryPacket[], limit: number): boolean {
  let run = 0;
  for (const p of frames) {
    const spinning = throttleFrac(p) >= THROTTLE_ON && brakeFrac(p) < BRAKE_ON
      && (Math.abs(p.TireSlipRatioRL) > limit || Math.abs(p.TireSlipRatioRR) > limit);
    run = spinning ? run + 1 : 0;
    if (run === WHEELSPIN_FRAMES) return true;
  }
  return false;
}

/** Issue and cause-tree id of a symptom in one corner phase. */
export function cornerSymptomId(cornerIndex: number, phase: Phase, kind: TuneIssueKind): string {
  return `c${cornerIndex}:${phase}:${kind}`;
}

/** Issue and cause-tree id of a lap-wide symptom. */
export function lapSymptomId(kind: TuneIssueKind, wheel?: TireCorner): string {
  return wheel ? `lap:${kind}:${wheel}` : `lap:${kind}`;
}

function classifyBalance(frontSlip: number, rearSlip: number): {
  balance: Balance;
  magnitude: number;
} {
  const magnitude = frontSlip - rearSlip;
  if (magnitude > BALANCE_THRESHOLD) return { balance: "understeer", magnitude };
  if (magnitude < -BALANCE_THRESHOLD) return { balance: "oversteer", magnitude };
  return { balance: "neutral", magnitude };
}

/** Native displacement alone cannot establish the fraction of available stroke. */
export function supportsBottoming(packet: TelemetryPacket): boolean {
  const suspension = tryGetGame(packet.gameId)?.telemetry.analysis?.suspensionTravel;
  return suspension?.source === "direct" && suspension.freshness === "continuous"
    && suspension.binding?.kind === "value"
    && suspension.binding.semanticId === "suspension.norm-suspension-travel";
}

function summarisePhase(phase: Phase, frames: TelemetryPacket[], spinLimit: number | null): PhaseSymptom {
  const frontSlip = mean(
    frames.map((p) => (Math.abs(p.TireSlipAngleFL) + Math.abs(p.TireSlipAngleFR)) / 2),
  );
  const rearSlip = mean(
    frames.map((p) => (Math.abs(p.TireSlipAngleRL) + Math.abs(p.TireSlipAngleRR)) / 2),
  );
  const { balance, magnitude } = classifyBalance(frontSlip, rearSlip);

  const locked = new Set(frames.flatMap(lockedWheels));

  const bottoming = frames.some(
    (p) =>
      supportsBottoming(p) && (p.NormSuspensionTravelFL > BOTTOM_TRAVEL ||
      p.NormSuspensionTravelFR > BOTTOM_TRAVEL ||
      p.NormSuspensionTravelRL > BOTTOM_TRAVEL ||
      p.NormSuspensionTravelRR > BOTTOM_TRAVEL),
  );

  return {
    phase,
    balance,
    balanceMagnitude: magnitude,
    brakeLockup: locked.size > 0,
    ...(locked.size > 0 && { lockupWheels: WHEELS.filter((wheel) => locked.has(wheel)) }),
    ...(phase === "exit" && spinLimit !== null && hasWheelspin(frames, spinLimit) && { wheelspin: true }),
    bottoming,
  };
}

/** Split a corner's frames into entry/mid/exit thirds by distance. */
function splitPhases(frames: TelemetryPacket[]): Record<Phase, TelemetryPacket[]> {
  const n = frames.length;
  const a = Math.floor(n / 3);
  const b = Math.floor((2 * n) / 3);
  return {
    entry: frames.slice(0, a),
    mid: frames.slice(a, b),
    exit: frames.slice(b),
  };
}

/** A corner's frames in entry, mid and exit order; null when the lap has too few of them. */
export function cornerPhaseFrames(packets: readonly TelemetryPacket[], corner: Corner): Record<Phase, TelemetryPacket[]> | null {
  const lapStart = packets[0]?.DistanceTraveled ?? 0;
  // detectCorners reports corner bounds relative to lap start, so match
  // frames on the same relative distance — not absolute DistanceTraveled,
  // which is cumulative and only coincides when a lap starts at 0.
  const frames = packets.filter((p) => {
    const rel = p.DistanceTraveled - lapStart;
    return rel >= corner.distanceStart && rel <= corner.distanceEnd;
  });
  return frames.length < 3 ? null : splitPhases(frames);
}

/** Lowest speed in the frames, km/h; undefined without a finite speed. */
export function lowestSpeedKph(frames: readonly TelemetryPacket[]): number | undefined {
  let lowest = Infinity;
  for (const { Speed } of frames) if (Number.isFinite(Speed) && Speed < lowest) lowest = Speed;
  return lowest === Infinity ? undefined : lowest * 3.6;
}

export function telemetryToSymptoms(
  packets: TelemetryPacket[],
  corners: readonly Corner[],
): TuneSymptoms {
  const cornerSymptoms: CornerSymptom[] = [];
  const understeerCorners: string[] = [];
  const oversteerCorners: string[] = [];
  const lockupCorners: string[] = [];
  const bottomingCorners: string[] = [];

  // Lap distance span, for placing each corner as a 0-1 fraction along the lap.
  const lapStart = packets.length > 0 ? packets[0].DistanceTraveled : 0;
  const lapSpan = packets.length > 0 ? packets[packets.length - 1].DistanceTraveled - lapStart : 0;

  const spinLimit = packets.length > 0 ? wheelspinLimit(packets[0].gameId) : null;

  for (const corner of corners) {
    const split = cornerPhaseFrames(packets, corner);
    if (!split) continue;
    const frames = [...split.entry, ...split.mid, ...split.exit];
    const phases: PhaseSymptom[] = (["entry", "mid", "exit"] as Phase[]).map(
      (phase) => summarisePhase(phase, split[phase], spinLimit),
    );

    const dominant = phases.filter((p) => p.balance !== "neutral");
    if (dominant.some((p) => p.balance === "understeer")) understeerCorners.push(corner.label);
    if (dominant.some((p) => p.balance === "oversteer")) oversteerCorners.push(corner.label);
    if (phases.some((p) => p.brakeLockup)) lockupCorners.push(corner.label);
    if (phases.some((p) => p.bottoming)) bottomingCorners.push(corner.label);

    // Corner mid-point is already relative to lap start, so it maps directly
    // onto the lap-distance span.
    const mid = (corner.distanceStart + corner.distanceEnd) / 2;
    const distanceFrac = lapSpan > 0 ? Math.min(1, Math.max(0, mid / lapSpan)) : undefined;
    const minSpeedKph = corner.minSpeedKph ?? lowestSpeedKph(frames);
    cornerSymptoms.push({
      index: corner.index,
      label: corner.label,
      distanceFrac,
      minSpeedKph,
      speedBand: classifySpeedBand(minSpeedKph),
      phases,
      load: cornerWeightTransfer(frames),
    });
  }

  // Aggregate balance: whichever tendency shows in more corners.
  let balance: Balance = "neutral";
  if (understeerCorners.length > oversteerCorners.length) balance = "understeer";
  else if (oversteerCorners.length > understeerCorners.length) balance = "oversteer";

  return {
    corners: cornerSymptoms,
    aggregate: {
      balance,
      understeerCorners,
      oversteerCorners,
      lockupCorners,
      bottomingCorners,
      tyrePressure: tyrePressureDeltas(packets),
      tyreTemp: tireTempSymptoms(packets),
      damper: packets.length > 0 && packets.every(supportsBottoming) ? damperSymptoms(packets) : null,
      weightTransfer: weightTransferSymptoms(packets),
      energy: energySymptoms(packets),
    },
  };
}

/** Null without virtual energy; a car that does not use it reports a constant 0. */
function energySymptoms(packets: readonly TelemetryPacket[]): EnergySymptoms | null {
  const levels = packets.flatMap((p) => {
    const level = p.lmu?.virtualEnergy;
    return level !== undefined && Number.isFinite(level) ? [level] : [];
  });
  if (!levels.some((level) => level > 0)) return null;
  const startFraction = levels[0]!;
  const endFraction = levels.at(-1)!;
  return { startFraction, endFraction, usedFraction: startFraction - endFraction };
}

/** ACC-only: mean hot pressure delta vs target window mid, per corner. */
function tyrePressureDeltas(packets: TelemetryPacket[]): TyreDeltas | null {
  const withPressure = packets.filter((p) => p.gameId === "acc" && p.TirePressureFrontLeft != null);
  if (withPressure.length === 0) return null;
  return {
    FL: mean(withPressure.map((p) => (p.TirePressureFrontLeft ?? 0))) - ACC_PRESSURE_TARGET,
    FR: mean(withPressure.map((p) => (p.TirePressureFrontRight ?? 0))) - ACC_PRESSURE_TARGET,
    RL: mean(withPressure.map((p) => (p.TirePressureRearLeft ?? 0))) - ACC_PRESSURE_TARGET,
    RR: mean(withPressure.map((p) => (p.TirePressureRearRight ?? 0))) - ACC_PRESSURE_TARGET,
  };
}
