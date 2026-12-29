import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { AnalysisTelemetryModel } from "@raceiq/shared/games/types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { EvidenceFinding, EvidenceId, EvidenceUnit, EvidenceValue, SkipReason, SymptomTreeKind } from "@raceiq/shared/racing/tuning/causes";
import type { TuneIssueKind } from "@raceiq/shared/racing/tuning/issues";
import { getPacketTireCompound, getTireCoreTempRange } from "@raceiq/shared/racing/live/tire-thresholds";
import type { Corner } from "../lap-analysis/corners";
import { steerScaleFor } from "../lap-analysis/metrics";
import { mean } from "./mean";
import { SOFT_RANGE_PCT } from "./tune-damper-symptoms";
import { PRESSURE_DELTA_WARN } from "./tune-issues";
import {
  ACC_PRESSURE_TARGET, BALANCE_THRESHOLD, BOTTOM_TRAVEL, BRAKE_ON, brakeFrac, type CornerSymptom, cornerPhaseFrames,
  hasNormalizedSlip, lockedWheels, LOCKUP_SLIP, lowestSpeedKph, type Phase, type PhaseSymptom, SLIP_RATIO,
  supportsBottoming, THROTTLE_ON, throttleFrac, type TuneSymptoms, wheelspinLimit,
} from "./tune-symptoms";
import type { TireCorner } from "./tune-tire-symptoms";

// Starting values, not established facts.
const FAST_ONLY_OTHERS_MAX = 0.25;
const ALL_SPEEDS_OTHERS_MIN = 0.5;
const STEERING_MIN = 0.15;
const TRAIL_BRAKING_SHARE = 0.8;
const STRAIGHT_LINE_SHARE = 0.2;
const BRAKE_OVERLAP_MIN = 0.2;
const THROTTLE_START = 0.1;
const THROTTLE_FULL = 0.8;
const FAST_THROTTLE_SECONDS = 0.4;
const ENTRY_SPEED_GAIN = 1.03;
const PRESSURE_GAIN_PSI = 0.5;
const REGEN_KW = 20;
const DEPLOY_NM = 20;
const ENERGY_USE_GAIN = 1.1;

type PhaseFrames = Record<Phase, TelemetryPacket[]>;

export interface StintLap {
  readonly lapId: number;
  readonly packets: readonly TelemetryPacket[];
  readonly symptoms: TuneSymptoms;
}

export interface CauseInput {
  readonly gameId: GameId;
  /** The lap's car, because AC Evo cars differ in what can be adjusted. */
  readonly carModel: string;
  readonly lapId: number;
  readonly packets: readonly TelemetryPacket[];
  readonly corners: readonly Corner[];
  readonly symptoms: TuneSymptoms;
  readonly stint: { readonly early: StintLap; readonly late: StintLap } | null;
}

/** One emitted symptom, or two that share an event, to be explained by one tree. */
export interface TreeSubject {
  readonly kind: SymptomTreeKind;
  readonly flag: TuneIssueKind;
  readonly symptomIds: [string, ...string[]];
  readonly at: { readonly corner: CornerSymptom; readonly phase: PhaseSymptom } | null;
  /** Wheels that slide, lock or read wrong, worst first. */
  readonly wheels: readonly TireCorner[];
}

export interface EvidenceContext {
  readonly input: CauseInput;
  readonly subject: TreeSubject;
  readonly channels: AnalysisTelemetryModel;
  /** Frames of every corner by corner index. */
  readonly frames: ReadonlyMap<number, PhaseFrames>;
}

export interface Measurement {
  readonly finding: EvidenceFinding;
  readonly values: [EvidenceValue, ...EvidenceValue[]];
}

type Outcome = Measurement | { readonly reason: SkipReason };

const skip = (reason: SkipReason): Outcome => ({ reason });

function found(finding: EvidenceFinding, value: number, unit: EvidenceUnit, reference: number | null): Measurement {
  return { finding, values: [{ value, unit, reference }] };
}

const highWhen = (over: boolean): EvidenceFinding => (over ? "high" : "low");

const NORM_TRAVEL = {
  FL: "NormSuspensionTravelFL", FR: "NormSuspensionTravelFR", RL: "NormSuspensionTravelRL", RR: "NormSuspensionTravelRR",
} as const satisfies Record<TireCorner, keyof TelemetryPacket>;

const PRESSURE = {
  FL: "TirePressureFrontLeft", FR: "TirePressureFrontRight", RL: "TirePressureRearLeft", RR: "TirePressureRearRight",
} as const satisfies Record<TireCorner, keyof TelemetryPacket>;

const RUMBLE = ["WheelOnRumbleStripFL", "WheelOnRumbleStripFR", "WheelOnRumbleStripRL", "WheelOnRumbleStripRR"] as const satisfies readonly (keyof TelemetryPacket)[];

const WHEEL_INDEX: Record<TireCorner, number> = { FL: 0, FR: 1, RL: 2, RR: 3 };
const FRONT_WHEELS = ["FL", "FR"] as const;
const REAR_WHEELS = ["RL", "RR"] as const;

function cornerFrames({ frames, subject }: EvidenceContext): PhaseFrames | null {
  return subject.at ? frames.get(subject.at.corner.index) ?? null : null;
}

function phaseFrames(context: EvidenceContext): readonly TelemetryPacket[] {
  const { at } = context.subject;
  return at ? cornerFrames(context)?.[at.phase.phase] ?? [] : [];
}

function peak(frames: readonly TelemetryPacket[], wheels: readonly TireCorner[], read: (p: TelemetryPacket, wheel: TireCorner) => number): number {
  let highest = 0;
  for (const p of frames) for (const wheel of wheels) {
    const value = read(p, wheel);
    if (value > highest) highest = value;
  }
  return highest;
}

const slipRatio = (p: TelemetryPacket, wheel: TireCorner) => Math.abs(p[SLIP_RATIO[wheel]]);
const travel = (p: TelemetryPacket, wheel: TireCorner) => p[NORM_TRAVEL[wheel]];
const underPower = (p: TelemetryPacket) => throttleFrac(p) >= THROTTLE_ON && brakeFrac(p) < BRAKE_ON;
const isBottomed = (p: TelemetryPacket, wheels: readonly TireCorner[]) => supportsBottoming(p) && wheels.some((wheel) => travel(p, wheel) > BOTTOM_TRAVEL);

/** Whether one phase of a corner shows the flag. */
function phaseHas(phase: PhaseSymptom, flag: TuneIssueKind): boolean {
  if (flag === "brake-lockup") return phase.brakeLockup;
  if (flag === "bottoming") return phase.bottoming;
  if (flag === "wheelspin") return phase.wheelspin === true;
  return phase.balance === flag;
}

function cornerHas(corner: CornerSymptom | undefined, phase: Phase, flag: TuneIssueKind): boolean {
  return corner?.phases.some((entry) => entry.phase === phase && phaseHas(entry, flag)) ?? false;
}

function lapHas({ corners, aggregate }: TuneSymptoms, { at, flag, wheels }: TreeSubject): boolean {
  if (at) return cornerHas(corners.find(({ index }) => index === at.corner.index), at.phase.phase, flag);
  if (flag === "tyre-pressure") {
    const { tyrePressure } = aggregate;
    return tyrePressure !== null && wheels.some((wheel) => tyrePressure[wheel] > PRESSURE_DELTA_WARN);
  }
  return aggregate.tyreTemp?.corners.some(({ corner, thermal }) => thermal === "cold" && wheels.includes(corner)) ?? false;
}

function steeringAmount(p: TelemetryPacket, gameId: GameId): number {
  const { center, range } = steerScaleFor(gameId);
  return Math.abs(p.Steer - center) / range;
}

/** The axle whose wheels reach the stops most often in these frames. */
export function bottomingWheels(frames: readonly TelemetryPacket[]): readonly TireCorner[] {
  const count = (wheels: readonly TireCorner[]) => frames.filter((p) => isBottomed(p, wheels)).length;
  return count(REAR_WHEELS) > count(FRONT_WHEELS) ? REAR_WHEELS : FRONT_WHEELS;
}

function balanceEvidence({ input, subject }: EvidenceContext): Measurement {
  const magnitude = Math.abs(subject.at?.phase.balanceMagnitude ?? 0);
  return found("present", magnitude, hasNormalizedSlip(input.gameId) ? "ratio" : "rad", BALANCE_THRESHOLD);
}

function tyreTempEvidence({ input, subject }: EvidenceContext, finding: EvidenceFinding): Measurement {
  const corners = input.symptoms.aggregate.tyreTemp?.corners.filter(({ corner }) => subject.wheels.includes(corner)) ?? [];
  const worst = corners.toSorted((a, b) => (finding === "hot" ? b.coreTempC - a.coreTempC : a.coreTempC - b.coreTempC))[0]!;
  if (finding === "low") return found("low", mean(corners.map(({ coreTempC }) => coreTempC)), "celsius", null);
  const range = getTireCoreTempRange(input.gameId, getPacketTireCompound(input.packets[0]!, WHEEL_INDEX[worst.corner]));
  return found(finding, worst.coreTempC, "celsius", finding === "hot" ? range.max : range.min);
}

/** The value that raised the symptom. */
export function symptomEvidence(context: EvidenceContext): Measurement {
  const { input, subject } = context;
  const { aggregate } = input.symptoms;
  const [wheel] = subject.wheels;
  switch (subject.flag) {
    case "brake-lockup":
      return found("present", peak(phaseFrames(context).filter((p) => brakeFrac(p) > BRAKE_ON), subject.wheels, slipRatio), "ratio", LOCKUP_SLIP);
    case "wheelspin":
      return found("present", peak(phaseFrames(context).filter(underPower), REAR_WHEELS, slipRatio), "ratio", wheelspinLimit(input.gameId));
    case "bottoming":
      return found("present", peak(phaseFrames(context), subject.wheels, travel), "fraction", BOTTOM_TRAVEL);
    case "tyre-pressure":
      return found("present", ACC_PRESSURE_TARGET + (wheel && aggregate.tyrePressure ? aggregate.tyrePressure[wheel] : 0), "psi", ACC_PRESSURE_TARGET);
    case "tyre-temp":
      return { ...tyreTempEvidence(context, "cold"), finding: "present" };
    case "energy-shortfall":
      return found("present", aggregate.energy?.endFraction ?? 0, "fraction", aggregate.energy?.usedFraction ?? null);
    default:
      return balanceEvidence(context);
  }
}

function speedSpread({ input, subject }: EvidenceContext): Outcome {
  if (!subject.at) return skip("mixed");
  const { phase } = subject.at.phase;
  const fast = input.symptoms.corners.filter(({ speedBand }) => speedBand === "fast");
  const others = input.symptoms.corners.filter(({ speedBand }) => speedBand !== "fast");
  if (fast.length === 0 || others.length < 2) return skip("not-enough-corners");
  const share = (corners: readonly CornerSymptom[]) => corners.filter((corner) => cornerHas(corner, phase, subject.flag)).length / corners.length;
  const fastShare = share(fast);
  const otherShare = share(others);
  if (fastShare === 0) return found("slow-only", fastShare, "fraction", otherShare);
  if (otherShare <= FAST_ONLY_OTHERS_MAX) return found("fast-only", fastShare, "fraction", otherShare);
  if (otherShare >= ALL_SPEEDS_OTHERS_MIN) return found("all-speeds", fastShare, "fraction", otherShare);
  return skip("mixed");
}

function stintSpread({ input: { stint }, subject }: EvidenceContext): Outcome {
  if (!stint) return skip("not-enough-laps");
  const early = lapHas(stint.early.symptoms, subject);
  const late = lapHas(stint.late.symptoms, subject);
  if (!early && !late) return skip("mixed");
  const finding = early && late ? "whole-stint" : early ? "early-only" : "late-only";
  return found(finding, Number(early) + Number(late), "count", 2);
}

function lockupSteering(context: EvidenceContext): Outcome {
  if (context.channels.slipRatio.source === "unavailable") return skip("channel-unavailable");
  const locked = phaseFrames(context).filter((p) => lockedWheels(p).some((wheel) => wheel === "FL" || wheel === "FR"));
  if (locked.length === 0) return skip("mixed");
  const share = locked.filter((p) => steeringAmount(p, context.input.gameId) >= STEERING_MIN).length / locked.length;
  const finding = share >= TRAIL_BRAKING_SHARE ? "trail-braking-only" : share <= STRAIGHT_LINE_SHARE ? "straight-line-only" : "both";
  return found(finding, share, "fraction", null);
}

function brakeOverlap(context: EvidenceContext): Outcome {
  const steering = phaseFrames(context).filter((p) => steeringAmount(p, context.input.gameId) >= STEERING_MIN);
  if (steering.length === 0) return skip("mixed");
  const brake = mean(steering.map(brakeFrac));
  return found(highWhen(brake >= BRAKE_OVERLAP_MIN), brake, "fraction", BRAKE_OVERLAP_MIN);
}

function throttleOnset(context: EvidenceContext): Outcome {
  const { at, flag } = context.subject;
  const frames = phaseFrames(context);
  if (!at || frames.length === 0) return skip("mixed");
  const throttle = mean(frames.map(throttleFrac));
  if (cornerHas(at.corner, "mid", flag)) return found("low", throttle, "fraction", THROTTLE_ON);
  const midIsNeutral = at.corner.phases.some(({ phase, balance }) => phase === "mid" && balance === "neutral");
  return midIsNeutral && throttle >= THROTTLE_ON ? found("high", throttle, "fraction", THROTTLE_ON) : skip("mixed");
}

function throttleRate(context: EvidenceContext): Outcome {
  const frames = cornerFrames(context);
  if (!frames) return skip("mixed");
  let start: number | null = null;
  for (const p of [...frames.mid, ...frames.exit]) {
    const throttle = throttleFrac(p);
    if (throttle < THROTTLE_START) start = p.CurrentLap;
    if (throttle < THROTTLE_FULL || start === null) continue;
    const seconds = p.CurrentLap - start;
    if (!(seconds > 0)) return skip("mixed");
    return found(highWhen(seconds < FAST_THROTTLE_SECONDS), seconds, "seconds", FAST_THROTTLE_SECONDS);
  }
  return skip("mixed");
}

function rearSlipSplit(context: EvidenceContext): Outcome {
  const limit = wheelspinLimit(context.input.gameId);
  if (limit === null) return skip("channel-unavailable");
  let most = 0;
  let other = 0;
  for (const p of phaseFrames(context).filter(underPower)) {
    const [left, right] = REAR_WHEELS.map((wheel) => slipRatio(p, wheel)) as [number, number];
    if (Math.max(left, right) <= most) continue;
    most = Math.max(left, right);
    other = Math.min(left, right);
  }
  if (most <= limit) return skip("mixed");
  if (other > limit) return found("both-wheels", most, "ratio", other);
  return other < limit / 2 ? found("one-wheel", most, "ratio", other) : skip("mixed");
}

function entrySpeed(context: EvidenceContext): Outcome {
  const { input, subject } = context;
  const frames = cornerFrames(context);
  const corner = input.corners.find(({ index }) => index === subject.at?.corner.index);
  const speeds = frames && entryAndApex(frames);
  if (!corner || !speeds) return skip("mixed");
  const references = [input.stint?.early, input.stint?.late].flatMap((lap) => {
    if (!lap || lap.lapId === input.lapId) return [];
    const reference = cornerPhaseFrames(lap.packets, corner);
    return reference ? entryAndApex(reference) ?? [] : [];
  });
  if (references.length === 0) return skip("not-enough-laps");
  const entry = mean(references.map((reference) => reference.entry));
  const apex = mean(references.map((reference) => reference.apex));
  return found(highWhen(speeds.entry >= entry * ENTRY_SPEED_GAIN && speeds.apex <= apex), speeds.entry, "kph", entry);
}

function entryAndApex(frames: PhaseFrames): { entry: number; apex: number } | null {
  const entry = lowestSpeedKph(frames.entry.slice(0, 1));
  const apex = lowestSpeedKph([...frames.entry, ...frames.mid, ...frames.exit]);
  return entry === undefined || apex === undefined ? null : { entry, apex };
}

function axleTemperature(context: EvidenceContext): Outcome {
  const { input, subject } = context;
  const { tyreTemp } = input.symptoms.aggregate;
  if (!tyreTemp) return skip("channel-unavailable");
  const states = tyreTemp.corners.filter(({ corner }) => subject.wheels.includes(corner)).map(({ thermal }) => thermal);
  if (states.length === 0) return skip("mixed");
  if (states.includes("hot")) return states.includes("cold") ? skip("mixed") : tyreTempEvidence(context, "hot");
  return tyreTempEvidence(context, states.includes("cold") ? "cold" : "low");
}

function pressureGain({ input: { stint }, channels, subject }: EvidenceContext): Outcome {
  if (channels.tirePressure.source === "unavailable") return skip("channel-unavailable");
  if (!stint) return skip("not-enough-laps");
  const lapMean = ({ packets }: StintLap) => mean(packets.flatMap((p) => subject.wheels.map((wheel) => p[PRESSURE[wheel]] ?? NaN)));
  const early = lapMean(stint.early);
  const late = lapMean(stint.late);
  if (!Number.isFinite(late - early)) return skip("channel-unavailable");
  return found(highWhen(late - early >= PRESSURE_GAIN_PSI), late - early, "psi", PRESSURE_GAIN_PSI);
}

function bottomingAxle({ input, subject, frames }: EvidenceContext): Outcome {
  if (!input.packets.some(supportsBottoming)) return skip("channel-unavailable");
  const corners = [...frames.values()].map(({ entry, mid, exit }) => [...entry, ...mid, ...exit]);
  const otherWheels = subject.wheels.includes("FL") ? REAR_WHEELS : FRONT_WHEELS;
  const share = (wheels: readonly TireCorner[]) => corners.filter((corner) => corner.some((p) => isBottomed(p, wheels))).length / corners.length;
  return corners.length === 0 ? skip("mixed") : found("present", share(subject.wheels), "fraction", share(otherWheels));
}

function damperRange({ input, subject }: EvidenceContext): Outcome {
  const { damper } = input.symptoms.aggregate;
  if (!damper) return skip("channel-unavailable");
  const range = Math.max(...damper.corners.filter(({ corner }) => subject.wheels.includes(corner)).map(({ travelRangePct }) => travelRangePct));
  return found(highWhen(range > SOFT_RANGE_PCT), range / 100, "fraction", SOFT_RANGE_PCT / 100);
}

function kerbContact(context: EvidenceContext): Outcome {
  const { surface } = context.channels;
  const sendsKerbs = surface.source !== "unavailable" && surface.binding?.kind === "group"
    && surface.binding.required.includes("tires.wheel-on-rumble-strip");
  if (!sendsKerbs) return skip("channel-unavailable");
  const bottomed = phaseFrames(context).filter((p) => isBottomed(p, context.subject.wheels));
  if (bottomed.length === 0) return skip("mixed");
  const share = bottomed.filter((p) => RUMBLE.some((wheel) => p[wheel] !== 0)).length / bottomed.length;
  return found(share > 0 ? "present" : "low", share, "fraction", null);
}

function lmuMean(frames: readonly TelemetryPacket[], read: (lmu: NonNullable<TelemetryPacket["lmu"]>) => number | undefined): number | null {
  const values = frames.flatMap((p) => {
    const value = p.lmu && read(p.lmu);
    return value !== undefined && Number.isFinite(value) ? [value] : [];
  });
  return values.length === 0 ? null : mean(values);
}

/** Magnitude: the braking frames already say which way the power flows, and the sign of the channel is unconfirmed. */
function regenPower(context: EvidenceContext): Outcome {
  const kilowatts = lmuMean(phaseFrames(context).filter((p) => brakeFrac(p) > BRAKE_ON), ({ regenKw }) => regenKw === undefined ? undefined : Math.abs(regenKw));
  return kilowatts === null ? skip("channel-unavailable") : found(highWhen(kilowatts >= REGEN_KW), kilowatts, "kw", REGEN_KW);
}

/** The LMU SDK documents negative motor torque as regeneration, so only positive torque is deployment. */
function deployTorque(context: EvidenceContext): Outcome {
  const torque = lmuMean(phaseFrames(context).filter((p) => throttleFrac(p) >= THROTTLE_ON), ({ motorTorque }) => motorTorque);
  return torque === null ? skip("channel-unavailable") : found(highWhen(torque > DEPLOY_NM), torque, "nm", DEPLOY_NM);
}

function energyUse({ input: { lapId, stint, symptoms } }: EvidenceContext): Outcome {
  const used = symptoms.aggregate.energy?.usedFraction;
  if (used === undefined) return skip("channel-unavailable");
  const early = stint && stint.early.lapId !== lapId ? stint.early.symptoms.aggregate.energy?.usedFraction : undefined;
  if (early === undefined || early <= 0) return skip("not-enough-laps");
  return found(highWhen(used >= early * ENERGY_USE_GAIN), used, "fraction", early);
}

export const MEASURE: Record<EvidenceId, (context: EvidenceContext) => Outcome> = {
  symptom: symptomEvidence,
  "speed-spread": speedSpread,
  "stint-spread": stintSpread,
  "lockup-steering": lockupSteering,
  "brake-overlap": brakeOverlap,
  "throttle-onset": throttleOnset,
  "throttle-rate": throttleRate,
  "rear-slip-split": rearSlipSplit,
  "entry-speed": entrySpeed,
  "axle-temperature": axleTemperature,
  "pressure-gain": pressureGain,
  "bottoming-axle": bottomingAxle,
  "damper-range": damperRange,
  "kerb-contact": kerbContact,
  "regen-power": regenPower,
  "deploy-torque": deployTorque,
  "energy-use": energyUse,
};
