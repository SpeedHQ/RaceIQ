import { formatTrailBrakeDetail } from "./trail-brake-detail";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { reportableLoss, accelDeficitLoss, speedDeficitLoss, sumLosses } from "../time-loss";
import type { AllWheelStates } from "../physics/vehicle";
import { appendInsights, INSIGHT_ORDER, insightAt, type LapInsight, type LowPedalWindowMeasure, type OrderedInsight, type SpeedUnitSystem, eventDurations, midFrame, EventRun, type TimeLossCtx } from "./types";
import { runSelectedInsightScan, type InsightAccumulator } from "./accumulator";

const MIN_LOW_PEDAL_WINDOW_SECONDS = 0.5;

interface BrakeRelease {
  onset: number;
  end: number;
  elapsed: number;
  coastSeconds: number;
}

interface ThrottleReversal {
  start: number;
  end: number;
  direction: number;
  lowSeconds: number;
  high: number;
  highSteer: boolean;
}

interface CornerExit {
  direction: number;
  peakSteer: number;
  apexSpeed: number;
  elapsed: number;
  stableStart: number;
  stableEnd: number;
  stableSeconds: number;
}

interface PickupLookahead {
  start: number;
  end: number;
  elapsed: number;
  direction: number;
}

function lowPedalWindowDetail(window: LowPedalWindowMeasure, unit: SpeedUnitSystem): string {
  const factor = unit === "imperial" ? 2.23694 : 3.6;
  return `${window.startLapS.toFixed(2)}–${window.endLapS.toFixed(2)} s (${window.seconds.toFixed(2)} s): both pedals at or below 2%; speed ${Math.round(window.startSpeedMps * factor)} to ${Math.round(window.endSpeedMps * factor)} ${unit === "imperial" ? "mph" : "km/h"}. Not a measured time loss.`;
}

/** Detectors write metric text; persisted insights are re-rendered in the user's unit system when read. */
export function localizeInsightSpeeds(insights: LapInsight[], unit: SpeedUnitSystem): LapInsight[] {
  return insights.map(insight => insight.lowPedalWindow ? { ...insight, detail: lowPedalWindowDetail(insight.lowPedalWindow, unit) } : insight);
}

function mergeThrottleEvents(
  events: [number, number][],
  telemetry: readonly TelemetryPacket[],
  maxGapSeconds: number,
): [number, number][] {
  events.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const event of events) {
    const last = merged[merged.length - 1];
    if (!last) {
      merged.push([...event]);
      continue;
    }
    let gap = 0;
    let continuous = true;
    for (let i = last[1]; i < event[0]; i++) {
      const seconds = (telemetry[i + 1].TimestampMS - telemetry[i].TimestampMS) / 1000;
      if (!(seconds > 0 && seconds <= 0.1)) {
        continuous = false;
        break;
      }
      if (i > last[1]) gap += seconds;
    }
    if (continuous && gap <= maxGapSeconds + 1e-9) last[1] = Math.max(last[1], event[1]);
    else merged.push([...event]);
  }
  return merged;
}

export function createCoreDrivingScan(
  telemetry: readonly TelemetryPacket[],
  ctx?: TimeLossCtx,
  wheelStates?: readonly AllWheelStates[],
  lapClock?: ArrayLike<number>,
): InsightAccumulator {
  const durationAt = (i: number): number => {
    if (i + 1 >= telemetry.length) return 0;
    const delta = (telemetry[i + 1].TimestampMS - telemetry[i].TimestampMS) / 1000;
    return Number.isFinite(delta) && delta > 0 && delta <= 0.1 ? delta : 0;
  };

  let lowStart = -1, longestStart = -1, longestEnd = -1, longestSeconds = 0;
  const trackLowPedalWindow = (index: number, previousSeconds: number, packet: TelemetryPacket): void => {
    if (!(previousSeconds > 0)) lowStart = -1;
    if (!hasBothPedalsReleased(packet)) {
      lowStart = -1;
      return;
    }
    if (lowStart < 0) lowStart = index;
    const elapsed = (packet.TimestampMS - telemetry[lowStart].TimestampMS) / 1000;
    if (elapsed >= MIN_LOW_PEDAL_WINDOW_SECONDS && elapsed > longestSeconds) {
      longestStart = lowStart;
      longestEnd = index;
      longestSeconds = elapsed;
    }
  };

  const limiter = new EventRun(10 / 60, 20 / 60);
  let maxRpm = 0;
  const trackRevLimiter = (index: number, seconds: number, packet: TelemetryPacket): void => {
    if (index === 0) maxRpm = packet.EngineMaxRpm;
    limiter.feed(index, seconds, maxRpm > 0 && packet.CurrentEngineRpm >= maxRpm - 50);
  };

  const coasting = new EventRun(0.5);
  let totalSeconds = 0;
  const coastBrakeEligible: boolean[] = [];
  const coastLookahead: { event: number; end: number; elapsed: number }[] = [];
  /** Braking or missing telemetry within half a second of a coast rules out a time loss for it. */
  const checkBrakingAfterCoast = (index: number, seconds: number, previousSeconds: number, packet: TelemetryPacket): void => {
    for (let pending = coastLookahead.length - 1; pending >= 0; pending--) {
      const state = coastLookahead[pending];
      if (index <= state.end) continue;
      if (previousSeconds <= 0 || seconds <= 0 || packet.Brake > 25) {
        coastBrakeEligible[state.event] = false;
        coastLookahead.splice(pending, 1);
      } else {
        state.elapsed += seconds;
        if (state.elapsed >= 0.5) coastLookahead.splice(pending, 1);
      }
    }
  };
  const trackCoasting = (index: number, seconds: number, previousSeconds: number, packet: TelemetryPacket): void => {
    totalSeconds += seconds > 0 ? seconds : 0;
    const coastCount = coasting.events.length;
    coasting.feed(index, seconds, packet.Accel < 5 && packet.Brake < 5 && packet.Speed * 2.23694 > 20);
    if (coasting.events.length > coastCount) {
      const event = coasting.events.length - 1;
      coastBrakeEligible[event] = true;
      coastLookahead.push({ event, end: coasting.events[event][1], elapsed: 0 });
    }
    checkBrakingAfterCoast(index, seconds, previousSeconds, packet);
  };

  const brakeAfter = new EventRun(3 / 60, 10 / 60);
  const earlyEvents: [number, number][] = [];
  const earlyOnsets: number[] = [];
  const earlyPending: BrakeRelease[] = [];
  /** Adds one sample after a brake release. Returns true once power while turning settles the outcome. */
  const settleBrakeRelease = (release: BrakeRelease, index: number, seconds: number, packet: TelemetryPacket): boolean => {
    release.elapsed += seconds;
    if (packet.Accel < 50) {
      if (release.onset < 0) release.onset = index;
      release.coastSeconds += seconds;
      return false;
    }
    if (!(packet.Accel > 140 && Math.abs(packet.Steer) > 25)) return false;
    if (release.coastSeconds >= 0.25) {
      earlyEvents.push([release.end, index]);
      earlyOnsets.push(release.onset);
    }
    return true;
  };
  /** A brake event closes only after its merge gap, so the samples since its release are read back first. */
  const openBrakeRelease = (end: number, index: number): void => {
    const release: BrakeRelease = { onset: -1, end, elapsed: 0, coastSeconds: 0 };
    for (let j = end + 1; j < index; j++) {
      const seconds = durationAt(j);
      if (seconds <= 0 || durationAt(j - 1) <= 0 || telemetry[j].Brake > 25 || release.elapsed >= 1.5) return;
      if (settleBrakeRelease(release, j, seconds, telemetry[j])) return;
    }
    earlyPending.push(release);
  };
  const trackCoastAfterBraking = (index: number, seconds: number, previousSeconds: number, packet: TelemetryPacket): void => {
    const brakeCount = brakeAfter.events.length;
    brakeAfter.feed(index, seconds, packet.Brake > 25);
    if (brakeAfter.events.length > brakeCount) openBrakeRelease(brakeAfter.events[brakeCount][1], index);
    for (let pending = earlyPending.length - 1; pending >= 0; pending--) {
      const release = earlyPending[pending];
      if (index <= release.end) continue;
      const expired = previousSeconds <= 0 || seconds <= 0 || packet.Brake > 25 || release.elapsed >= 1.5;
      if (expired || settleBrakeRelease(release, index, seconds, packet)) earlyPending.splice(pending, 1);
    }
  };

  const brakeSlow = new EventRun(5 / 60, 10 / 60);
  const overSlowOnsets: number[] = [];
  const overSlowEvents: [number, number][] = [];
  const slowestFrameAfterRelease = (brakeEnd: number): number => {
    let slowest = brakeEnd;
    for (let j = brakeEnd + 1, elapsed = 0; j < telemetry.length && elapsed < 2; j++) {
      if (durationAt(j - 1) <= 0 || durationAt(j) <= 0 || telemetry[j].Brake > 25) break;
      elapsed += durationAt(j);
      if (telemetry[j].Speed < telemetry[slowest].Speed) slowest = j;
    }
    return slowest;
  };
  const resumesPowerWhileTurning = (from: number): boolean => {
    for (let j = from, elapsed = 0; j < telemetry.length && elapsed < 1; j++) {
      const seconds = durationAt(j);
      if (seconds <= 0 || telemetry[j].Brake > 25) return false;
      elapsed += seconds;
      if (telemetry[j].Accel > 80 && Math.abs(telemetry[j].Steer) > 25) return true;
    }
    return false;
  };
  // Corner-speed lookahead is bounded to two seconds plus one from its apex.
  const checkCornerSpeed = (brakeEnd: number): void => {
    const releaseSpeed = telemetry[brakeEnd].Speed;
    if (!(releaseSpeed * 2.23694 >= 25)) return;
    const slowest = slowestFrameAfterRelease(brakeEnd);
    if (!((releaseSpeed - telemetry[slowest].Speed) / releaseSpeed >= 0.08)) return;
    if (!resumesPowerWhileTurning(slowest)) return;
    let onset = brakeEnd + 1;
    while (!(telemetry[onset].Speed < releaseSpeed)) onset++;
    overSlowEvents.push([brakeEnd, slowest]);
    overSlowOnsets.push(onset);
  };
  const trackCornerSpeedReduction = (index: number, seconds: number, packet: TelemetryPacket): void => {
    const brakeCount = brakeSlow.events.length;
    brakeSlow.feed(index, seconds, packet.Brake > 25);
    if (brakeSlow.events.length > brakeCount) checkCornerSpeed(brakeSlow.events[brakeCount][1]);
  };

  const brakeTrail = new EventRun(3 / 60);
  let trailOnset = -1;
  const trailPackets: number[] = [];
  const trackTrailBraking = (index: number, seconds: number, packet: TelemetryPacket): void => {
    const braking = packet.Brake > 10;
    if (trailOnset < 0 && braking && Math.abs(packet.Steer) > 15) trailOnset = index;
    const zoneCount = brakeTrail.events.length;
    brakeTrail.feed(index, seconds, braking);
    const zoneRecorded = brakeTrail.events.length > zoneCount;
    if (zoneRecorded && trailOnset >= 0) trailPackets.push(trailOnset);
    if (zoneRecorded || !braking || seconds <= 0) trailOnset = -1;
  };

  const earlyPower = new EventRun(0.1, 0.15);
  const trackCornerPower = (index: number, seconds: number, packet: TelemetryPacket, wheels: AllWheelStates | undefined): void => {
    earlyPower.feed(index, seconds,
      activeExit(packet) && packet.Accel > 100 && Math.abs(packet.Steer) > 40 && (wheelSlipping(wheels) || isOverRotating(packet)));
  };

  const earlyCorrectionEvents: [number, number][] = [];
  const binaryCorrectionEvents: [number, number][] = [];
  let reversal: ThrottleReversal | undefined;
  const measureReversal = (start: number, end: number, direction: number, lowSeconds: number): ThrottleReversal | undefined => {
    let highSeconds = 0;
    let high = Number.POSITIVE_INFINITY;
    let highSteer = false;
    for (let j = end; j >= start; j--) {
      const packet = telemetry[j];
      if (!(packet.Accel >= 100)) continue;
      highSeconds += durationAt(j);
      high = Math.min(high, packet.Accel);
      highSteer ||= Math.abs(packet.Steer) > 40;
    }
    return highSeconds >= 0.1 ? { start, end, direction, lowSeconds, high, highSteer } : undefined;
  };
  /** Sample time while the car stays loaded in a turn of this direction, otherwise 0. */
  const loadedTurnSeconds = (i: number, direction: number): number => isLoadedTurn(telemetry[i], direction) ? durationAt(i) : 0;
  /** Looks back up to a second for the low-high throttle application that this lift ends. */
  const findReversal = (index: number, liftSeconds: number, direction: number): ThrottleReversal | undefined => {
    let start = -1, end = -1;
    for (let j = index - 1, elapsed = 0; j >= 0 && elapsed < 1; j--) {
      const seconds = loadedTurnSeconds(j, direction);
      if (seconds <= 0) return undefined;
      elapsed += seconds;
      const throttle = telemetry[j].Accel;
      if (throttle >= 100) {
        start = j;
        if (end >= 0) continue;
        if (elapsed > 0.25) return undefined;
        end = j;
      } else if (start >= 0 && throttle < 25) {
        return measureReversal(start, end, direction, liftSeconds);
      }
    }
    return undefined;
  };
  /** The lift counts once the throttle stays low for a tenth of a second in the same turn. */
  const confirmReversal = (state: ThrottleReversal, seconds: number, packet: TelemetryPacket): void => {
    if (seconds <= 0 || !activeExit(packet) || packet.Accel >= 25 ||
      Math.sign(packet.Steer) !== state.direction || Math.abs(packet.Steer) < 20) {
      reversal = undefined;
      return;
    }
    state.lowSeconds += seconds;
    if (!(state.lowSeconds >= 0.1)) return;
    if (state.highSteer) earlyCorrectionEvents.push([state.start, state.end]);
    if (state.high >= 230) binaryCorrectionEvents.push([state.start, state.end]);
    reversal = undefined;
  };
  const trackThrottleReversal = (index: number, seconds: number, packet: TelemetryPacket): void => {
    if (reversal) confirmReversal(reversal, seconds, packet);
    if (reversal || index === 0) return;
    const lifted = telemetry[index - 1].Accel >= 25 && packet.Accel < 25;
    if (lifted && activeExit(packet) && Math.abs(packet.Steer) >= 20) {
      reversal = findReversal(index, seconds, Math.sign(packet.Steer));
    }
  };

  const turns = new EventRun(0.25, 0.1);
  const delayedEvents: [number, number][] = [];
  let turnStart = -1;
  let turnDirection = 0;
  let turnValid = true;
  let turnPeakSteer = 0;
  let turnApexSpeed = Number.POSITIVE_INFINITY;
  let exit: CornerExit | undefined;
  let exitLookahead: PickupLookahead | undefined;
  const extendTurn = (index: number, packet: TelemetryPacket): void => {
    if (turnStart < 0) {
      turnStart = index;
      turnDirection = Math.sign(packet.Steer);
      turnPeakSteer = 0;
      turnApexSpeed = Number.POSITIVE_INFINITY;
      turnValid = true;
    }
    if (Math.sign(packet.Steer) !== turnDirection) turnValid = false;
    turnPeakSteer = Math.max(turnPeakSteer, Math.abs(packet.Steer));
    turnApexSpeed = Math.min(turnApexSpeed, packet.Speed);
  };
  const finishTurn = (): void => {
    if (turnValid) exit = {
      direction: turnDirection,
      peakSteer: turnPeakSteer,
      apexSpeed: turnApexSpeed,
      elapsed: 0,
      stableStart: -1,
      stableEnd: -1,
      stableSeconds: 0,
    };
    turnStart = -1;
  };
  /** Records the low-throttle window once the car stays unwound for half a second after it. */
  const confirmDelayedPickup = (state: PickupLookahead, seconds: number, packet: TelemetryPacket): void => {
    if (seconds <= 0 || !activeExit(packet) || Math.abs(packet.Steer) > 25 || steersAgainst(packet, state.direction)) {
      exitLookahead = undefined;
      return;
    }
    state.elapsed += seconds;
    if (state.elapsed >= 0.5) {
      delayedEvents.push([state.start, state.end]);
      exitLookahead = undefined;
    }
  };
  const finishExit = (state: CornerExit): void => {
    if (state.stableSeconds >= 0.6) {
      exitLookahead = { start: state.stableStart, end: state.stableEnd, elapsed: 0, direction: state.direction };
    }
    exit = undefined;
  };
  const extendLowThrottle = (state: CornerExit, index: number, seconds: number): void => {
    if (state.stableStart < 0) state.stableStart = index;
    state.stableEnd = index;
    state.stableSeconds += seconds;
  };
  const trackExit = (
    state: CornerExit, index: number, seconds: number, previousSeconds: number, packet: TelemetryPacket, wheels: AllWheelStates | undefined,
  ): void => {
    const previous = telemetry[index - 1];
    if (leavesExit(packet, previous, state.direction, seconds)) {
      exit = undefined;
      return;
    }
    state.elapsed += seconds;
    const unloaded = allWheelsGrip(wheels) && isUnloaded(packet, previous, previousSeconds);
    if (unloaded && packet.Accel >= 80) {
      finishExit(state);
      return;
    }
    if (unloaded && holdsLowThrottle(packet, state)) {
      extendLowThrottle(state, index, seconds);
    } else if (state.stableStart >= 0) {
      exit = undefined;
      return;
    }
    if (state.elapsed >= 3) finishExit(state);
  };
  const trackDelayedPickup = (
    index: number, seconds: number, previousSeconds: number, packet: TelemetryPacket, wheels: AllWheelStates | undefined,
  ): void => {
    const turning = activeExit(packet) && Math.abs(packet.Steer) >= 30;
    if (turning) {
      exit = undefined;
      extendTurn(index, packet);
    }
    const turnCount = turns.events.length;
    turns.feed(index, seconds, turning);
    if (turns.events.length > turnCount) finishTurn();
    else if (!turns.isOpen) turnStart = -1;
    if (exitLookahead) confirmDelayedPickup(exitLookahead, seconds, packet);
    if (exit && !turning) trackExit(exit, index, seconds, previousSeconds, packet, wheels);
  };

  return {
    observe(index, seconds, previousSeconds, wheelState) {
      const packet = telemetry[index];
      const wheels = wheelState ?? wheelStates?.[index];
      trackLowPedalWindow(index, previousSeconds, packet);
      trackRevLimiter(index, seconds, packet);
      trackCoasting(index, seconds, previousSeconds, packet);
      trackCoastAfterBraking(index, seconds, previousSeconds, packet);
      trackCornerSpeedReduction(index, seconds, packet);
      trackTrailBraking(index, seconds, packet);
      trackCornerPower(index, seconds, packet, wheels);
      trackThrottleReversal(index, seconds, packet);
      trackDelayedPickup(index, seconds, previousSeconds, packet, wheels);
    },
    finish(ref) {
      limiter.finish();
      coasting.finish();
      const trailCountBeforeFinish = brakeTrail.events.length;
      brakeTrail.finish();
      if (brakeTrail.events.length > trailCountBeforeFinish && trailOnset >= 0) trailPackets.push(trailOnset);
      brakeAfter.finish();
      brakeSlow.finish();
      earlyPower.finish();
      turns.finish();
      const limiterEvents = limiter.events;
      const coastEvents = coasting.events;
      const trailEvents = brakeTrail.events;
      const throttleEvents = mergeThrottleEvents([...earlyPower.events, ...earlyCorrectionEvents], telemetry, 0.15);
      const binaryEvents = mergeThrottleEvents(binaryCorrectionEvents, telemetry, 0.3);
      const reference = ctx && ref ? { ...ctx, ref } : ctx;
      const coastLosses = reference
        ? coastEvents.map(([start, end], event) => coastBrakeEligible[event] !== false
          ? speedDeficitLoss(telemetry as TelemetryPacket[], reference.dt, start, end, telemetry[start].Speed)
          : undefined) : [];
      const revLosses = reference
        ? limiterEvents.map(([start, end]) => accelDeficitLoss(telemetry as TelemetryPacket[], reference.dt, start, end, reference.ref))
        : [];
      const output: OrderedInsight[] = [];
      appendInsights(output, INSIGHT_ORDER.revLimiter, limiterEvents.length ? {
        id: "driving-rev-limiter", category: "driving",
        severity: limiterEvents.length >= 5 ? "warning" : "info",
        label: "Rev Limiter",
        detail: `Hit limiter ${limiterEvents.length} time${limiterEvents.length > 1 ? "s" : ""}`,
        frameIndices: midFrame(limiterEvents), occurrencePackets: limiterEvents.map(([start]) => start),
        timeLossS: reference ? reportableLoss(sumLosses(revLosses)) : undefined,
      } : null);
      appendInsights(output, INSIGHT_ORDER.coasting, coastEvents.length ? {
        id: "driving-coasting", category: "driving",
        severity: coasting.acceptedSeconds > 2 ? "warning" : "info",
        label: "Coasting",
        detail: `${coastEvents.length} zone${coastEvents.length > 1 ? "s" : ""}, ${((coasting.acceptedSeconds / totalSeconds) * 100).toFixed(1)}% of lap`,
        frameIndices: midFrame(coastEvents), occurrencePackets: coastEvents.map(([start]) => start),
        timeLossS: reference ? reportableLoss(sumLosses(coastLosses)) : undefined,
      } : null);
      if (longestStart >= 0) {
        const start = telemetry[longestStart], end = telemetry[longestEnd];
        const lowPedalWindow = { startLapS: lapClock ? lapClock[longestStart]! : start.CurrentLap, endLapS: lapClock ? lapClock[longestEnd]! : end.CurrentLap, seconds: longestSeconds, startSpeedMps: start.Speed, endSpeedMps: end.Speed };
        appendInsights(output, INSIGHT_ORDER.lowPedalWindow, {
          id: "driving-low-pedal-window", category: "driving", severity: "info", label: "Longest Low-Pedal Interval",
          detail: lowPedalWindowDetail(lowPedalWindow, "metric"),
          frameIndices: [longestStart, longestEnd], occurrencePackets: [longestStart], lowPedalWindow,
        });
      }
      appendInsights(output, INSIGHT_ORDER.trailBraking, trailEvents.length ? {
        id: "driving-trail-brake", category: "driving", severity: "info", label: "Trail Braking",
        detail: formatTrailBrakeDetail({ trailZones: trailPackets.length, brakeZones: trailEvents.length }),
        frameIndices: midFrame(trailEvents), occurrencePackets: trailPackets,
      } : null);
      appendInsights(output, INSIGHT_ORDER.earlyBraking, earlyEvents.length ? {
        id: "driving-early-braking", category: "driving", severity: "info", label: "Coast After Braking",
        detail: `${earlyEvents.length} corner${earlyEvents.length > 1 ? "s" : ""} — low throttle after brake release, then power while turning. Without a comparable corner reference, this does not establish early braking or lost time.`,
        frameIndices: midFrame(earlyEvents), occurrencePackets: earlyOnsets,
      } : null);
      appendInsights(output, INSIGHT_ORDER.overSlowing, overSlowEvents.length ? {
        id: "driving-over-slowing", category: "driving", severity: "info", label: "Corner Speed Reduction",
        detail: `${overSlowEvents.length} corner${overSlowEvents.length > 1 ? "s" : ""} — speed fell after brake release before power resumed while turning. Corner geometry and grip may require this; excess slowing or lost time is not established.`,
        occurrencePackets: overSlowOnsets,
        frameIndices: overSlowEvents.map(([, minIndex]) => minIndex),
      } : null);
      appendInsights(output, INSIGHT_ORDER.earlyThrottle, throttleEvents.length ? {
        id: "driving-early-throttle", category: "driving",
        severity: throttleEvents.length >= 5 ? "warning" : "info",
        label: "Corner Throttle Correction",
        detail: `${throttleEvents.length} zone${throttleEvents.length > 1 ? "s" : ""} — corner power coincided with wheelspin, excess rotation, or an abrupt corrective lift`,
        frameIndices: midFrame(throttleEvents), occurrencePackets: throttleEvents.map(([start]) => start),
      } : null);
      appendInsights(output, INSIGHT_ORDER.binaryThrottle, binaryEvents.length ? {
        id: "driving-binary-throttle", category: "driving",
        severity: binaryEvents.length >= 3 ? "warning" : "info",
        label: "Abrupt Corner Throttle",
        detail: `${binaryEvents.length} corner power reversal${binaryEvents.length > 1 ? "s" : ""} — near-full throttle followed by a rapid lift while still turning`,
        frameIndices: midFrame(binaryEvents), occurrencePackets: binaryEvents.map(([start]) => start),
      } : null);
      appendInsights(output, INSIGHT_ORDER.delayedThrottlePickup, delayedEvents.length ? {
        id: "driving-delayed-throttle-pickup", category: "driving", severity: "info",
        label: "Low Throttle After Unwind",
        detail: `${delayedEvents.length} exit${delayedEvents.length > 1 ? "s" : ""} — low throttle continued after steering and lateral load reduced. No matched clean-corner reference; available grip and time loss are not established.`,
        frameIndices: midFrame(delayedEvents), occurrencePackets: delayedEvents.map(([start]) => start),
      } : null);
      return output;
    },
  };
}


function activeExit(p: TelemetryPacket): boolean {
  return p.IsRaceOn !== 0 && p.Speed > 13.4 && p.Brake < 10 && !(p.Clutch > 25) &&
    !(p.HandBrake > 0) && p.Gear !== 0 &&
    !p.iracing?.onPitRoad && !(p.f1?.pitLimiterStatus) &&
    !(p.f1?.pitLaneTimerActive) && (!p.acc?.pitStatus || p.acc.pitStatus === "out");
}

function wheelSlipping(ws: AllWheelStates | undefined): boolean {
  return !!ws && (ws.fl.state === "spin" || ws.fr.state === "spin" ||
    ws.rl.state === "spin" || ws.rr.state === "spin");
}

function allWheelsGrip(ws: AllWheelStates | undefined): boolean {
  return !ws || (ws.fl.state === "grip" && ws.fr.state === "grip" &&
    ws.rl.state === "grip" && ws.rr.state === "grip");
}

function hasBothPedalsReleased(p: TelemetryPacket): boolean {
  return p.Accel >= 0 && p.Accel <= 5 && p.Brake >= 0 && p.Brake <= 5 &&
    p.Speed > 0 && Number.isFinite(p.CurrentLap) && p.CurrentLap >= 0;
}

function isOverRotating(p: TelemetryPacket): boolean {
  return Number.isFinite(p.AccelerationX) &&
    Math.abs(p.AngularVelocityY) > Math.abs(p.AccelerationX) / p.Speed + 0.3;
}

function isLoadedTurn(p: TelemetryPacket, direction: number): boolean {
  return activeExit(p) && Math.sign(p.Steer) === direction && Math.abs(p.Steer) >= 25 &&
    (Math.abs(p.AngularVelocityY) > 0.15 || Math.abs(p.AccelerationX) > 2);
}

function steersAgainst(p: TelemetryPacket, direction: number): boolean {
  return Math.abs(p.Steer) > 10 && Math.sign(p.Steer) !== direction;
}

function leavesExit(p: TelemetryPacket, previous: TelemetryPacket | undefined, direction: number, seconds: number): boolean {
  return seconds <= 0 || !activeExit(p) || steersAgainst(p, direction) ||
    Math.abs(p.Steer) > Math.abs(previous?.Steer ?? p.Steer) + 5;
}

function isUnloaded(p: TelemetryPacket, previous: TelemetryPacket | undefined, previousSeconds: number): boolean {
  return Number.isFinite(p.AccelerationX) && Number.isFinite(p.AngularVelocityY) &&
    Math.abs(p.AccelerationX) < 4 && Math.abs(p.AngularVelocityY) * p.Speed < 4 &&
    !!previous && previousSeconds > 0 &&
    Math.abs(p.AngularVelocityY - previous.AngularVelocityY) / previousSeconds < 1.5;
}

function holdsLowThrottle(p: TelemetryPacket, exit: CornerExit): boolean {
  return Math.abs(p.Steer) <= Math.min(18, exit.peakSteer * 0.45) &&
    p.Speed >= exit.apexSpeed * 0.98 && p.Accel < 50;
}

export function detectCoasting(telemetry: TelemetryPacket[], ctx?: TimeLossCtx): LapInsight | null {
  const durations = ctx?.dt ?? eventDurations(telemetry);
  return insightAt(runSelectedInsightScan(telemetry, createCoreDrivingScan(telemetry, ctx), { durations, wheelStates: ctx?.wheelStates, ref: ctx?.ref }), INSIGHT_ORDER.coasting);
}

export function detectEarlyBraking(telemetry: TelemetryPacket[]): LapInsight | null {
  return insightAt(runSelectedInsightScan(telemetry, createCoreDrivingScan(telemetry)), INSIGHT_ORDER.earlyBraking);
}

export function detectOverSlowing(telemetry: TelemetryPacket[]): LapInsight | null {
  return insightAt(runSelectedInsightScan(telemetry, createCoreDrivingScan(telemetry)), INSIGHT_ORDER.overSlowing);
}

export function detectEarlyThrottle(telemetry: TelemetryPacket[], wheelStates?: readonly AllWheelStates[]): LapInsight | null {
  return insightAt(runSelectedInsightScan(telemetry, createCoreDrivingScan(telemetry, undefined, wheelStates), { wheelStates }), INSIGHT_ORDER.earlyThrottle);
}

export function detectBinaryThrottle(telemetry: TelemetryPacket[]): LapInsight | null {
  return insightAt(runSelectedInsightScan(telemetry, createCoreDrivingScan(telemetry)), INSIGHT_ORDER.binaryThrottle);
}

export function detectDelayedThrottlePickup(telemetry: TelemetryPacket[], wheelStates?: readonly AllWheelStates[]): LapInsight | null {
  return insightAt(runSelectedInsightScan(telemetry, createCoreDrivingScan(telemetry, undefined, wheelStates), { wheelStates }), INSIGHT_ORDER.delayedThrottlePickup);
}
