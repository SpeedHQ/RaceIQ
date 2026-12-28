import type { GameId } from '@raceiq/shared/games/ids';
import type { TelemetryPacket } from '@raceiq/shared/telemetry/types';
import { lapClockSeconds } from '../../../laps/lap-clock';
import { createWheelCalibration, type AllWheelStates } from '../physics/vehicle';
import { createAccelReferenceCollector } from '../time-loss';
import type { InsightAccumulator } from './accumulator';
import { createBufferedScan } from './buffered-detectors';
import { createTireScan } from './tires';
import { createElectronicScan } from './electronics';
import { createCoreDrivingScan } from './driving-core';
import { createAdvancedDrivingScan } from './driving-advanced';
import { createMechanicalScan } from './mechanical';
import { detectorCoverage, readInsightChannels, unavailableReasons } from './scan-coverage';
import { createTrackLimitsScan } from './track-limits';
import { INSIGHT_DETECTORS, INSIGHT_ORDER, type LapDetectorCoverage, type LapAnalysisContext, type LapInsight, type OrderedInsight, type TimeLossCtx } from './types';

/**
 * FM, F1 and iRacing TimestampMS already contains simulator time. Kunos
 * timestamps are acquisition time; LMU's source clock is CurrentRaceTime.
 * Leaves source packets untouched for replay and aligns every detector window.
 */
function onSimulatorClock(source: TelemetryPacket[], lapClock: ArrayLike<number> | null): TelemetryPacket[] {
  const clockAt = (packet: TelemetryPacket, index: number) => {
    if (!lapClock) return packet.CurrentRaceTime;
    return packet.CurrentLap === undefined ? undefined : lapClock[index];
  };
  const alreadyAligned = !source.some((packet, index) => {
    const time = clockAt(packet, index);
    return time !== undefined && packet.TimestampMS !== time * 1000;
  });
  if (alreadyAligned) return source;
  return source.map((packet, index) => {
    const time = clockAt(packet, index);
    if (time === undefined) return { ...packet, TimestampMS: packet.TimestampMS };
    return { ...packet, TimestampMS: Number.isFinite(time) && time >= 0 ? time * 1000 : NaN };
  });
}

/** Feeds every detector in one traversal. Returns the lap's usable telemetry in seconds. */
function observeLap(
  telemetry: TelemetryPacket[],
  detectors: readonly InsightAccumulator[],
  dt: number[],
  states: AllWheelStates[] | undefined,
  acceleration: ReturnType<typeof createAccelReferenceCollector>,
): number {
  const calibration = createWheelCalibration();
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
    const wheel = states ? state : undefined;
    for (const detector of detectors) detector.observe(i, seconds, previousSeconds, wheel);
    previousSeconds = seconds;
  }
  return usableSeconds;
}

export function runInsightScanWithCoverage(sourceTelemetry: TelemetryPacket[], gameId: GameId, context?: LapAnalysisContext): { insights: LapInsight[]; detectorCoverage: LapDetectorCoverage[] } {
  // Kunos laps can open with frames still on the previous lap's clock; the lap clock keeps them continuous.
  const lapClock = gameId === "acc" || gameId === "ac-evo" ? lapClockSeconds(sourceTelemetry) : null;
  const telemetry = lapClock || gameId === "lmu" ? onSimulatorClock(sourceTelemetry, lapClock) : sourceTelemetry;
  const channels = readInsightChannels(telemetry, gameId, context);
  const { primaryTemperature, separateCoreTemperature, physicalSlipAngles } = channels;
  const packetUnit = channels.telemetry.tireTemperature.packetUnit;
  const reasons = unavailableReasons(channels);

  const dt = new Array<number>(telemetry.length);
  const states = channels.wheelRotation ? new Array<AllWheelStates>(telemetry.length) : undefined;
  const ctx: TimeLossCtx = { dt, ref: { bins: [] }, wheelStates: states };
  const buffered = createBufferedScan(telemetry, channels.physicalSuspensionStroke, channels.wheelRotation);
  const tires = createTireScan(telemetry, packetUnit, {
    primaryTemperature, primaryTemperatureUnit: packetUnit,
    separateCoreTemperature: separateCoreTemperature ? { packetUnit: separateCoreTemperature.packetUnit } : undefined,
    surfaceProfile: channels.surfaceProfile, temperatureSplit: !!separateCoreTemperature || primaryTemperature, pressureAnalysis: channels.tirePressure,
  });
  const aidOptions = { wheelRotationAvailable: channels.wheelRotation, wheelStates: states };
  const electronic = createElectronicScan(telemetry, {
    abs: { ...aidOptions, nativeChannelAvailable: channels.nativeAbs, nativeChannelExplicit: gameId === "ac-evo" },
    tractionControl: { ...aidOptions, nativeChannelAvailable: channels.nativeTractionControl, nativeChannelExplicit: channels.nativeTractionControlActive || gameId === "ac-evo",
      nativeValues: channels.nativeTractionControlActive ? context?.tractionControlActive : context?.tractionControlIntervention },
    f1Enabled: gameId === 'f1-2025',
  });
  const core = createCoreDrivingScan(telemetry, ctx, states, lapClock ?? undefined);
  const advanced = createAdvancedDrivingScan(telemetry, { ctx, physicalSlipAngles, racingLine: context?.racingLine });
  const mechanical = createMechanicalScan(telemetry, { packetUnit: channels.telemetry.fuel.packetUnit });
  const trackLimits = createTrackLimitsScan(telemetry, context?.trackBoundaries, context?.segments);
  if (trackLimits.unavailableReason) reasons[INSIGHT_ORDER.wheelsOffTrack] = trackLimits.unavailableReason;
  const detectors: InsightAccumulator[] = [buffered, tires, electronic, core, advanced, mechanical, trackLimits];

  const acceleration = createAccelReferenceCollector();
  const usableSeconds = observeLap(telemetry, detectors, dt, states, acceleration);
  if (usableSeconds + 1e-9 < 1 / 6) {
    return { insights: [], detectorCoverage: INSIGHT_DETECTORS.map((detector) => ({ ...detector, status: "unavailable", reason: "Insufficient valid-duration lap telemetry" })) };
  }
  ctx.ref = acceleration.finish();
  const ranked: OrderedInsight[] = [];
  for (const detector of detectors) ranked.push(...detector.finish(ctx.ref));
  ranked.sort((a, b) => a.order - b.order);
  const insights = ranked.map(({ insight }) => insight);
  return { insights, detectorCoverage: detectorCoverage(insights, reasons) };
}

export function runInsightScan(telemetry: TelemetryPacket[], gameId: GameId, context?: LapAnalysisContext): LapInsight[] {
  return runInsightScanWithCoverage(telemetry, gameId, context).insights;
}
