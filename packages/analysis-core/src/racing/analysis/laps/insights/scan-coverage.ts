import { getGame } from '@raceiq/shared/games/registry';
import type { GameId } from '@raceiq/shared/games/ids';
import type { AnalysisTelemetryMetric, TelemetryModel } from '@raceiq/shared/games/types';
import type { TelemetryPacket } from '@raceiq/shared/telemetry/types';
import { INSIGHT_DETECTORS, INSIGHT_ORDER, type LapDetectorCoverage, type LapAnalysisContext, type LapInsight } from './types';

/** What the game declares and this lap contains, as far as the insight detectors need it. */
interface InsightChannels {
  gameId: GameId;
  telemetry: TelemetryModel;
  primaryTemperature: boolean;
  separateCoreTemperature: TelemetryModel["tireCarcassTemperature"];
  surfaceProfile: boolean;
  wheelRotation: boolean;
  wheelRotationSampled: boolean;
  tirePressure: boolean;
  physicalSlipAngles: boolean;
  physicalSuspensionStroke: boolean;
  suspensionTravelSampled: boolean;
  nativeAbs: boolean;
  nativeTractionControlActive: boolean;
  nativeTractionControl: boolean;
  f1Sampled: boolean;
  pedalInputsSampled: boolean;
}

interface UnavailableRule {
  orders: readonly number[];
  reason: string;
  applies(channels: InsightChannels): boolean;
}

const hasTireTemperature = (channels: InsightChannels) => channels.primaryTemperature || !!channels.separateCoreTemperature;
const lacksWheelSamples = (channels: InsightChannels) => channels.wheelRotation && !channels.wheelRotationSampled;

/** A later rule replaces the reason of an earlier one for the same detector. */
const UNAVAILABLE_RULES: readonly UnavailableRule[] = [
  {
    orders: [INSIGHT_ORDER.overload], reason: "Continuous direct suspension-travel channel unavailable",
    applies: (channels) => !channels.physicalSuspensionStroke,
  },
  {
    orders: [INSIGHT_ORDER.kerbRiding], reason: "Direct suspension travel unavailable",
    applies: (channels) => !channels.suspensionTravelSampled,
  },
  {
    orders: [INSIGHT_ORDER.lockups, INSIGHT_ORDER.wheelspin, INSIGHT_ORDER.brakeTractionLoss, INSIGHT_ORDER.throttleTractionLoss],
    reason: "Continuous direct wheel-rotation telemetry unavailable",
    applies: (channels) => !channels.wheelRotation,
  },
  {
    orders: [INSIGHT_ORDER.overheat, INSIGHT_ORDER.tempSplit], reason: "Tire temperature channel unavailable",
    applies: (channels) => !hasTireTemperature(channels),
  },
  {
    orders: [INSIGHT_ORDER.coreOverheat], reason: "Tire carcass-temperature channel unavailable",
    applies: (channels) => !hasTireTemperature(channels),
  },
  {
    orders: [INSIGHT_ORDER.surfaceProfile], reason: "Continuous direct tire surface profile unavailable",
    applies: (channels) => !channels.surfaceProfile,
  },
  {
    orders: [INSIGHT_ORDER.rapidPressureLoss, INSIGHT_ORDER.pressureImbalance], reason: "Continuous direct tire-pressure telemetry unavailable",
    applies: (channels) => !channels.tirePressure,
  },
  {
    orders: [INSIGHT_ORDER.absActivation], reason: "Neither native ABS activity nor wheel-rotation inference is available",
    applies: (channels) => !channels.wheelRotation && !channels.nativeAbs,
  },
  {
    orders: [INSIGHT_ORDER.tractionControlActivation], reason: "Neither native traction-control activity nor wheel-rotation inference is available",
    applies: (channels) => !channels.wheelRotation && !channels.nativeTractionControl,
  },
  {
    orders: [INSIGHT_ORDER.unusedDrs, INSIGHT_ORDER.ersDepletion], reason: "F1 telemetry capability unavailable",
    applies: (channels) => channels.gameId !== "f1-2025",
  },
  {
    orders: [INSIGHT_ORDER.unusedDrs, INSIGHT_ORDER.ersDepletion], reason: "F1 extension telemetry unavailable in this lap",
    applies: (channels) => channels.gameId === "f1-2025" && !channels.f1Sampled,
  },
  {
    orders: [INSIGHT_ORDER.lockups, INSIGHT_ORDER.wheelspin, INSIGHT_ORDER.brakeTractionLoss, INSIGHT_ORDER.throttleTractionLoss, INSIGHT_ORDER.steeringSawing],
    reason: "Wheel-rotation samples unavailable in this lap",
    applies: lacksWheelSamples,
  },
  {
    orders: [INSIGHT_ORDER.absActivation], reason: "Neither native ABS activity nor wheel-rotation samples are available",
    applies: (channels) => lacksWheelSamples(channels) && !channels.nativeAbs,
  },
  {
    orders: [INSIGHT_ORDER.tractionControlActivation], reason: "Neither native traction-control activity nor wheel-rotation samples are available",
    applies: (channels) => lacksWheelSamples(channels) && !channels.nativeTractionControl,
  },
  {
    orders: [INSIGHT_ORDER.lateBrakingOvershoot, INSIGHT_ORDER.understeerScrub], reason: "Direct physical tire slip-angle telemetry unavailable",
    applies: (channels) => !channels.physicalSlipAngles,
  },
  {
    orders: [INSIGHT_ORDER.steeringSawing], reason: "Wheel-rotation evidence for rear slip unavailable",
    applies: (channels) => !channels.wheelRotation,
  },
  {
    orders: [INSIGHT_ORDER.boost], reason: "Game does not provide boost telemetry",
    applies: (channels) => !channels.telemetry.boost,
  },
  {
    orders: [INSIGHT_ORDER.peakPower], reason: "Game does not provide power telemetry",
    applies: (channels) => !channels.telemetry.power,
  },
  {
    orders: [INSIGHT_ORDER.lowPedalWindow], reason: "Lap time, speed or pedal inputs unavailable",
    applies: (channels) => !channels.pedalInputsSampled,
  },
];

/** Insight ids that do not start with their detector's id. */
const INSIGHT_ID_ALIASES: Partial<Record<number, string>> = {
  [INSIGHT_ORDER.fuel]: "mech-fuel",
  [INSIGHT_ORDER.peakPower]: "mech-peak-power",
  [INSIGHT_ORDER.boost]: "mech-boost-anomaly",
};

function isContinuousDirect(metric: AnalysisTelemetryMetric | undefined): boolean {
  return metric?.source === "direct" && metric.freshness === "continuous";
}

function isDirectlyBound(metric: AnalysisTelemetryMetric | undefined, semanticId: string): boolean {
  return metric?.source === "direct" && metric.binding?.kind === "value" && metric.binding.semanticId === semanticId;
}

function hasSuspensionTravel(packet: TelemetryPacket): boolean {
  const { SuspensionTravelMFL: fl, SuspensionTravelMFR: fr, SuspensionTravelMRL: rl, SuspensionTravelMRR: rr } = packet;
  return Number.isFinite(fl) && Number.isFinite(fr) && Number.isFinite(rl) && Number.isFinite(rr) &&
    (fl !== 0 || fr !== 0 || rl !== 0 || rr !== 0);
}

function hasPedalInputs(packet: TelemetryPacket): boolean {
  return Number.isFinite(packet.CurrentLap) && Number.isFinite(packet.Accel) && Number.isFinite(packet.Brake) && Number.isFinite(packet.Speed);
}

const NATIVE_ABS_GAMES: ReadonlySet<GameId> = new Set<GameId>(["acc", "ac-evo"]);

function hasNativeAbs(telemetry: readonly TelemetryPacket[], gameId: GameId): boolean {
  return NATIVE_ABS_GAMES.has(gameId) && telemetry.some((packet) => Number.isFinite(packet.acc?.absIntervention));
}

function hasTractionControlActivity(context: LapAnalysisContext | undefined): boolean {
  return context?.tractionControlActive?.some((value) => typeof value === "boolean") ?? false;
}

function hasTractionControlIntervention(context: LapAnalysisContext | undefined): boolean {
  return context?.tractionControlIntervention?.some((value) => Number.isFinite(value)) ?? false;
}

type LapChannel =
  | "wheelRotationSampled" | "suspensionTravelSampled" | "nativeAbs" | "nativeTractionControlActive"
  | "nativeTractionControl" | "f1Sampled" | "pedalInputsSampled";

function declaredChannels(gameId: GameId): Omit<InsightChannels, LapChannel> {
  const model = getGame(gameId).telemetry;
  const analysis = model.analysis;
  return {
    gameId,
    telemetry: model,
    primaryTemperature: isContinuousDirect(analysis?.tireTemperature),
    separateCoreTemperature: isDirectlyBound(analysis?.tireTemperature, "tire.temperature.core") ? undefined : model.tireCarcassTemperature,
    surfaceProfile: model.tireSurfaceProfile?.freshness === "continuous",
    wheelRotation: isContinuousDirect(analysis?.wheelRotation),
    tirePressure: isContinuousDirect(analysis?.tirePressure),
    physicalSlipAngles: isDirectlyBound(analysis?.slipAngle, "tires.tire-slip-angle"),
    physicalSuspensionStroke: isContinuousDirect(analysis?.suspensionTravel) && isDirectlyBound(analysis?.suspensionTravel, "suspension.norm-suspension-travel"),
  };
}

export function readInsightChannels(telemetry: readonly TelemetryPacket[], gameId: GameId, context: LapAnalysisContext | undefined): InsightChannels {
  const declared = declaredChannels(gameId);
  const nativeTractionControlActive = hasTractionControlActivity(context);
  return {
    ...declared,
    wheelRotationSampled: declared.wheelRotation && telemetry.some((packet) => Number.isFinite(packet.WheelRotationSpeedFL) && Number.isFinite(packet.WheelRotationSpeedFR)),
    suspensionTravelSampled: telemetry.some(hasSuspensionTravel),
    nativeAbs: hasNativeAbs(telemetry, gameId),
    nativeTractionControlActive,
    nativeTractionControl: nativeTractionControlActive || hasTractionControlIntervention(context),
    f1Sampled: gameId === "f1-2025" && telemetry.some((packet) => !!packet.f1),
    pedalInputsSampled: telemetry.some(hasPedalInputs),
  };
}

/** Why each detector could not run on this lap, by insight order. */
export function unavailableReasons(channels: InsightChannels): Record<number, string> {
  const reasons: Record<number, string> = {};
  for (const rule of UNAVAILABLE_RULES) {
    if (!rule.applies(channels)) continue;
    for (const order of rule.orders) reasons[order] = rule.reason;
  }
  return reasons;
}

/** Detectors this game can never supply, assuming a lap contains everything the game is able to send. */
export function unsupportedDetectors(gameId: GameId): string[] {
  const reasons = unavailableReasons({
    ...declaredChannels(gameId),
    wheelRotationSampled: true,
    suspensionTravelSampled: true,
    nativeAbs: NATIVE_ABS_GAMES.has(gameId),
    nativeTractionControlActive: true,
    nativeTractionControl: true,
    f1Sampled: true,
    pedalInputsSampled: true,
  });
  return INSIGHT_DETECTORS.flatMap((detector, order) => (reasons[order] ? [detector.id] : []));
}

function reportsDetector(insight: LapInsight, detectorId: string, order: number): boolean {
  return insight.id === detectorId || insight.id.startsWith(`${detectorId}-`) || insight.id === INSIGHT_ID_ALIASES[order];
}

export function detectorCoverage(insights: readonly LapInsight[], reasons: Readonly<Record<number, string>>): LapDetectorCoverage[] {
  return INSIGHT_DETECTORS.map((detector, order) => {
    const finding = insights.find((insight) => reportsDetector(insight, detector.id, order));
    if (finding) return { ...detector, label: order === INSIGHT_ORDER.kerbRiding ? finding.label : detector.label, status: "finding" };
    const reason = reasons[order];
    return reason ? { ...detector, status: "unavailable", reason } : { ...detector, status: "checked" };
  });
}
