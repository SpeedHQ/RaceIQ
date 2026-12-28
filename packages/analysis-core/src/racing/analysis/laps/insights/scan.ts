import { getGame } from '@raceiq/shared/games/registry';
import { lapClockSeconds } from '../../../laps/lap-clock';
import type { GameId } from '@raceiq/shared/games/ids';
import type { TelemetryPacket } from '@raceiq/shared/telemetry/types';
import { createWheelCalibration, type AllWheelStates } from '../physics/vehicle';
import { createAccelReferenceCollector, type AccelReference } from '../time-loss';
import { createBufferedScan } from './buffered-detectors';
import { createTireScan } from './tires';
import { createElectronicScan } from './electronics';
import { createCoreDrivingScan } from './driving-core';
import { createAdvancedDrivingScan } from './driving-advanced';
import { createMechanicalScan } from './mechanical';
import { createTrackLimitsScan } from './track-limits';
import { INSIGHT_DETECTORS, INSIGHT_ORDER, type LapDetectorCoverage, type LapAnalysisContext, type LapInsight, type OrderedInsight, type TimeLossCtx } from './types';

export interface InsightAccumulator {
  observe(index: number, seconds: number, previousSeconds: number, wheelState?: AllWheelStates): void;
  finish(ref?: AccelReference): OrderedInsight[];
}

/** Standalone exports select only their own detector family. */
export function runSelectedInsightScan(
  telemetry: readonly TelemetryPacket[],
  state: InsightAccumulator,
  options?: { durations?: readonly number[]; wheelStates?: readonly AllWheelStates[]; ref?: AccelReference },
): OrderedInsight[] {
  const dt = options?.durations;
  const states = options?.wheelStates;
  let previous = 0;
  for (let i = 0; i < telemetry.length; i++) {
    const delta = i + 1 < telemetry.length ? (telemetry[i + 1].TimestampMS - telemetry[i].TimestampMS) / 1000 : 0;
    const seconds = dt ? (dt[i] ?? 0) : Number.isFinite(delta) && delta > 0 && delta <= 0.1 ? delta : 0;
    state.observe(i, seconds, dt ? (dt[i - 1] ?? 0) : previous, states?.[i]);
    previous = seconds;
  }
  return state.finish(options?.ref);
}

export function runInsightScanWithCoverage(sourceTelemetry: TelemetryPacket[], gameId: GameId, context?: LapAnalysisContext): { insights: LapInsight[]; detectorCoverage: LapDetectorCoverage[] } {
  // FM, F1 and iRacing TimestampMS already contains simulator time. Kunos
  // and GT7 timestamps are acquisition time; LMU's source clock is CurrentRaceTime.
  // Leave source packets untouched for replay and align every detector window.
  const useClock = gameId === "acc" || gameId === "ac-evo" || gameId === "lmu" || gameId === "gt7";
  // Kunos laps can open with frames still on the previous lap's clock; the lap clock keeps them continuous.
  const lapClock = useClock && gameId !== "lmu" ? lapClockSeconds(sourceTelemetry) : null;
  const clockAt = (packet: TelemetryPacket, index: number) => lapClock ? (packet.CurrentLap === undefined ? undefined : lapClock[index]) : packet.CurrentRaceTime;
  const telemetry = useClock && sourceTelemetry.some((packet, index) => { const time = clockAt(packet, index); return time !== undefined && packet.TimestampMS !== time * 1000; })
    ? sourceTelemetry.map((packet, index) => {
      const time = clockAt(packet, index);
      return { ...packet, TimestampMS: time === undefined ? packet.TimestampMS : Number.isFinite(time) && time >= 0 ? time * 1000 : NaN };
    })
    : sourceTelemetry;
  const game = getGame(gameId);
  const tireTemperatureUnit = game.telemetry.tireTemperature.packetUnit;
  const tireTemperature = game.telemetry.analysis?.tireTemperature;
  const primaryTemperature = tireTemperature?.source === 'direct' && tireTemperature.freshness === 'continuous';
  const primaryCore = tireTemperature?.source === 'direct' && tireTemperature.binding?.kind === 'value' && tireTemperature.binding.semanticId === 'tire.temperature.core';
  const separateCoreTemperature = primaryCore ? undefined : game.telemetry.tireCarcassTemperature;
  const surfaceProfile = game.telemetry.tireSurfaceProfile?.freshness === 'continuous';
  const wheelRotation = game.telemetry.analysis?.wheelRotation;
  const wheelEnabled = wheelRotation?.source === 'direct' && wheelRotation.freshness === 'continuous';
  const tirePressure = game.telemetry.analysis?.tirePressure;
  const pressureEnabled = tirePressure?.source === 'direct' && tirePressure.freshness === 'continuous';
  const slipAngle = game.telemetry.analysis?.slipAngle;
  const physicalSlipAngles = slipAngle?.source === 'direct' && slipAngle.binding?.kind === 'value' && slipAngle.binding.semanticId === 'tires.tire-slip-angle';
  const suspension = game.telemetry.analysis?.suspensionTravel;
  const physicalSuspensionStroke = suspension?.source === 'direct' && suspension.freshness === 'continuous' && suspension.binding?.kind === 'value' && suspension.binding.semanticId === 'suspension.norm-suspension-travel';
  const nativeAid = gameId === 'acc' || gameId === 'ac-evo';
  const nativeAbs = nativeAid && telemetry.some((packet) => Number.isFinite(packet.acc?.absIntervention));
  const nativeTcActive = context?.tractionControlActive?.some((value) => typeof value === "boolean") ?? false;
  const nativeTc = nativeTcActive || (context?.tractionControlIntervention?.some((value) => Number.isFinite(value)) ?? false);
  const unavailableReason: Record<number, string> = {};
  if (!physicalSuspensionStroke) unavailableReason[0] = "Continuous direct suspension-travel channel unavailable";
  if (!telemetry.some((packet) => Number.isFinite(packet.SuspensionTravelMFL) &&
    Number.isFinite(packet.SuspensionTravelMFR) && Number.isFinite(packet.SuspensionTravelMRL) &&
    Number.isFinite(packet.SuspensionTravelMRR) && (packet.SuspensionTravelMFL !== 0 ||
      packet.SuspensionTravelMFR !== 0 || packet.SuspensionTravelMRL !== 0 || packet.SuspensionTravelMRR !== 0))) {
    unavailableReason[INSIGHT_ORDER.kerbRiding] = "Direct suspension travel unavailable";
  }
  if (!wheelEnabled) for (const order of [5, 6, 15, 22]) unavailableReason[order] = "Continuous direct wheel-rotation telemetry unavailable";
  if (!primaryTemperature && !separateCoreTemperature) for (const order of [2, 8]) unavailableReason[order] = "Tire temperature channel unavailable";
  if (!primaryTemperature && !separateCoreTemperature) unavailableReason[3] = "Tire carcass-temperature channel unavailable";
  if (!surfaceProfile) unavailableReason[4] = "Continuous direct tire surface profile unavailable";
  if (!pressureEnabled) for (const order of [9, 10]) unavailableReason[order] = "Continuous direct tire-pressure telemetry unavailable";
  if (!wheelEnabled && !nativeAbs) unavailableReason[11] = "Neither native ABS activity nor wheel-rotation inference is available";
  if (!wheelEnabled && !nativeTc) unavailableReason[12] = "Neither native traction-control activity nor wheel-rotation inference is available";
  if (gameId !== "f1-2025") for (const order of [13, 14]) unavailableReason[order] = "F1 telemetry capability unavailable";
  if (gameId === 'f1-2025' && !telemetry.some((packet) => packet.f1)) for (const order of [13, 14]) unavailableReason[order] = "F1 extension telemetry unavailable in this lap";
  if (wheelEnabled && !telemetry.some((packet) => Number.isFinite(packet.WheelRotationSpeedFL) && Number.isFinite(packet.WheelRotationSpeedFR))) {
    for (const order of [5, 6, 15, 22, 31]) unavailableReason[order] = "Wheel-rotation samples unavailable in this lap";
    if (!nativeAbs) unavailableReason[11] = "Neither native ABS activity nor wheel-rotation samples are available";
    if (!nativeTc) unavailableReason[12] = "Neither native traction-control activity nor wheel-rotation samples are available";
  }
  if (!physicalSlipAngles) for (const order of [28, 29]) unavailableReason[order] = "Direct physical tire slip-angle telemetry unavailable";
  if (!wheelEnabled) unavailableReason[31] = "Wheel-rotation evidence for rear slip unavailable";
  if (!game.telemetry.boost) unavailableReason[36] = "Game does not provide boost telemetry";
  if (!game.telemetry.power) unavailableReason[35] = "Game does not provide power telemetry";
  if (!telemetry.some(p => Number.isFinite(p.CurrentLap) && Number.isFinite(p.Accel) && Number.isFinite(p.Brake) && Number.isFinite(p.Speed))) {
    unavailableReason[INSIGHT_ORDER.lowPedalWindow] = "Lap time, speed or pedal inputs unavailable";
  }

  const dt = new Array<number>(telemetry.length);
  const states = wheelEnabled ? new Array<AllWheelStates>(telemetry.length) : undefined;
  const ctx: TimeLossCtx = { dt, ref: { bins: [] }, wheelStates: states };
  const buffered = createBufferedScan(telemetry, physicalSuspensionStroke, wheelEnabled);
  const tires = createTireScan(telemetry, tireTemperatureUnit, {
    primaryTemperature, primaryTemperatureUnit: tireTemperatureUnit,
    separateCoreTemperature: separateCoreTemperature ? { packetUnit: separateCoreTemperature.packetUnit } : undefined,
    surfaceProfile: !!surfaceProfile, temperatureSplit: !!separateCoreTemperature || primaryTemperature, pressureAnalysis: !!pressureEnabled,
  });
  const aidOptions = { wheelRotationAvailable: wheelEnabled, wheelStates: states };
  const electronic = createElectronicScan(telemetry, {
    abs: { ...aidOptions, nativeChannelAvailable: nativeAbs, nativeChannelExplicit: gameId === "ac-evo" },
    tractionControl: { ...aidOptions, nativeChannelAvailable: nativeTc, nativeChannelExplicit: nativeTcActive || gameId === "ac-evo",
      nativeValues: nativeTcActive ? context?.tractionControlActive : context?.tractionControlIntervention },
    f1Enabled: gameId === 'f1-2025',
  });
  const core = createCoreDrivingScan(telemetry, ctx, states, lapClock ?? undefined);
  const advanced = createAdvancedDrivingScan(telemetry, { ctx, physicalSlipAngles, racingLine: context?.racingLine });
  const mechanical = createMechanicalScan(telemetry, { packetUnit: game.telemetry.fuel.packetUnit });
  const trackLimits = createTrackLimitsScan(telemetry, context?.trackBoundaries, context?.segments);
  if (trackLimits.unavailableReason) unavailableReason[INSIGHT_ORDER.wheelsOffTrack] = trackLimits.unavailableReason;
  const detectors: InsightAccumulator[] = [buffered, tires, electronic, core, advanced, mechanical, trackLimits];
  const calibration = createWheelCalibration();
  const acceleration = createAccelReferenceCollector();
  let usableSeconds = 0;
  let previousSeconds = 0;
  for (let i = 0; i < telemetry.length; i++) {
    const packet = telemetry[i];
    const next = telemetry[i + 1];
    const delta = next ? (next.TimestampMS - packet.TimestampMS) / 1000 : 0;
    const seconds = Number.isFinite(delta) && delta > 0 && delta <= 0.1 ? delta : 0;
    dt[i] = seconds;
    usableSeconds += seconds;
    const state = calibration.observe(packet, telemetry[i - 1], seconds, previousSeconds, i);
    if (states) states[i] = state;
    acceleration.observe(packet, next, seconds, state);
    const wheel = wheelEnabled ? state : undefined;
    for (const detector of detectors) detector.observe(i, seconds, previousSeconds, wheel);
    previousSeconds = seconds;
  }
  if (usableSeconds + 1e-9 < 1 / 6) {
    return { insights: [], detectorCoverage: INSIGHT_DETECTORS.map((detector) => ({ ...detector, status: "unavailable", reason: "Insufficient valid-duration lap telemetry" })) };
  }
  ctx.ref = acceleration.finish();
  const ranked: OrderedInsight[] = [];
  for (const detector of detectors) ranked.push(...detector.finish(ctx.ref));
  ranked.sort((a, b) => a.order - b.order);
  const insights = ranked.map(({ insight }) => insight);
  const coverage = INSIGHT_DETECTORS.map((detector, order) => {
    const aliases: Record<number, string[]> = { 34: ["mech-fuel"], 35: ["mech-peak-power"], 36: ["mech-boost-anomaly"] };
    const findings = insights.filter((insight) => insight.id === detector.id || insight.id.startsWith(`${detector.id}-`) || aliases[order]?.includes(insight.id));
    const reason = unavailableReason[order];
    return { ...detector, label: order === INSIGHT_ORDER.kerbRiding ? findings[0]?.label ?? detector.label : detector.label,
      status: findings.length ? "finding" as const : reason ? "unavailable" as const : "checked" as const, ...(findings.length || !reason ? {} : { reason }) };
  });
  return { insights, detectorCoverage: coverage };
}

export function runInsightScan(telemetry: TelemetryPacket[], gameId: GameId, context?: LapAnalysisContext): LapInsight[] {
  return runInsightScanWithCoverage(telemetry, gameId, context).insights;
}
