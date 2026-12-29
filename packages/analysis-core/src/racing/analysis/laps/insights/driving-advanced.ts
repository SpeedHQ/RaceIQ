import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LapPathPoint } from "@raceiq/shared/racing/tracks/path";
import { reportableLoss, accelDeficitLoss, sumLosses } from "../time-loss";
import { steerBalance, steerBalanceFromSignals, type AllWheelStates, type SteerBalance } from "../physics/vehicle";
import { appendInsights, INSIGHT_ORDER, insightAt, type LapInsight, type OrderedInsight } from "./types";
import { EventRun, midFrame, type RacingLineReference, type TimeLossCtx } from "./types";

import type { AccelReference } from "../time-loss";
import { runSelectedInsightScan, type InsightAccumulator } from "./accumulator";

interface AdvancedDrivingScanOptions {
  ctx?: TimeLossCtx;
  physicalSlipAngles?: boolean;
  racingLine?: RacingLineReference;
}

interface LiftCandidate {
  start: number;
  onset: number;
  onsetAccel: number;
  lookahead: number;
  spin: boolean;
}

interface LiftRecovery {
  start: number;
  onset: number;
  recovered: number;
  postSeconds: number;
  spin: boolean;
}

/** Current and longest uninterrupted stretch of overshoot evidence in one corner. */
interface OverlapRun {
  current: number;
  start: number;
  longest: number;
  onset: number;
  peak: number;
}

interface CornerSummary {
  direction: number;
  candidates: number;
  geometrySeconds: number;
  minimumOutside: number;
  geometric: OverlapRun;
  fallback: OverlapRun;
}

export function createAdvancedDrivingScan(
  telemetry: readonly TelemetryPacket[],
  options: AdvancedDrivingScanOptions = {},
): InsightAccumulator {
  const physicalSlipAngles = options.physicalSlipAngles ?? true;
  let previous = telemetry[0];

  const drag = new EventRun(0.25);
  const trackBrakeDrag = (index: number, seconds: number, packet: TelemetryPacket): void => {
    const brake = packet.Brake / 255;
    drag.feed(index, seconds, packet.Accel / 255 > 0.5 && brake > 0.005 && brake < 0.25);
  };

  const under = new EventRun(10 / 60, 20 / 60);
  const over = new EventRun(10 / 60, 20 / 60);
  const trackBalance = (index: number, seconds: number, packet: TelemetryPacket, balance: SteerBalance | undefined): void => {
    under.feed(index, seconds, Math.abs(packet.Steer) >= 25 &&
      balance?.state === "understeer" && balance.severity > 0.4);
    over.feed(index, seconds, balance?.state === "oversteer" && balance.severity > 0.4);
  };

  const sawing = new EventRun(10 / 60, 0.5);
  const reversalTimes: number[] = [];
  let reversalHead = 0;
  let lastSteeringDirection = 0;
  const recordSteeringDirection = (direction: number, timestampMs: number): void => {
    if (lastSteeringDirection !== 0 && direction !== lastSteeringDirection) reversalTimes.push(timestampMs);
    lastSteeringDirection = direction;
  };
  const trackSteeringSawing = (index: number, seconds: number, previousSeconds: number, packet: TelemetryPacket): void => {
    if (!hasSteeringRate(packet, seconds, previousSeconds)) {
      lastSteeringDirection = 0;
      reversalTimes.length = 0;
      reversalHead = 0;
      sawing.feed(index, seconds, false);
      return;
    }
    const derivative = (packet.Steer - previous.Steer) / previousSeconds;
    if (Math.abs(derivative) >= 300) recordSteeringDirection(Math.sign(derivative), packet.TimestampMS);
    while (reversalHead < reversalTimes.length && packet.TimestampMS - reversalTimes[reversalHead] >= 1000) reversalHead++;
    if (reversalHead >= 64) {
      reversalTimes.splice(0, reversalHead);
      reversalHead = 0;
    }
    sawing.feed(index, seconds, reversalTimes.length - reversalHead >= 4);
  };

  const kerbWithRumble = new EventRun(2 / 60, 20 / 60);
  const kerbWithoutRumble = new EventRun(2 / 60, 20 / 60);
  let hasRumble = false;
  const trackKerbStrikes = (index: number, seconds: number, previousSeconds: number, packet: TelemetryPacket): void => {
    const onKerb = touchesRumbleStrip(packet);
    hasRumble ||= onKerb;
    let travelRate = 0;
    if (previousSeconds > 0 && seconds > 0 && packet.Speed * 2.23694 >= 30) {
      travelRate = Math.max(
        Math.abs(packet.SuspensionTravelMFL - previous.SuspensionTravelMFL),
        Math.abs(packet.SuspensionTravelMFR - previous.SuspensionTravelMFR),
        Math.abs(packet.SuspensionTravelMRL - previous.SuspensionTravelMRL),
        Math.abs(packet.SuspensionTravelMRR - previous.SuspensionTravelMRR),
      ) / previousSeconds;
    }
    kerbWithRumble.feed(index, seconds, onKerb && travelRate > 0.3);
    kerbWithoutRumble.feed(index, seconds, travelRate > 0.2);
  };

  const downshifts: number[] = [];
  const downshiftOnsets: number[] = [];
  const pendingDownshifts: { start: number; elapsed: number; shiftTime: number }[] = [];
  let shiftElapsed = 0;
  let lastShiftElapsed = Number.NEGATIVE_INFINITY;
  let maxRpm = 0;
  const queueDownshift = (index: number, previousSeconds: number, packet: TelemetryPacket): void => {
    if (previousSeconds <= 0) {
      lastShiftElapsed = Number.NEGATIVE_INFINITY;
      pendingDownshifts.length = 0;
      return;
    }
    shiftElapsed += previousSeconds;
    if (packet.Gear > 0 && previous.Gear > packet.Gear &&
      shiftElapsed - lastShiftElapsed + 1e-9 >= 1) {
      pendingDownshifts.push({ start: index, elapsed: 0, shiftTime: shiftElapsed });
    }
  };
  /** A downshift counts when RPM reaches the limiter within 0.3 s; the next one can count a second later. */
  const confirmDownshifts = (index: number, seconds: number, packet: TelemetryPacket): void => {
    for (let pending = 0; pending < pendingDownshifts.length;) {
      const state = pendingDownshifts[pending];
      if (seconds <= 0 || state.shiftTime - lastShiftElapsed + 1e-9 < 1) {
        pendingDownshifts.splice(pending, 1);
      } else if (maxRpm > 0 && packet.CurrentEngineRpm >= maxRpm * 0.97) {
        downshifts.push(index);
        downshiftOnsets.push(state.start);
        lastShiftElapsed = state.shiftTime;
        pendingDownshifts.splice(pending, 1);
      } else {
        state.elapsed += seconds;
        if (state.elapsed >= 0.3 - 1e-9) pendingDownshifts.splice(pending, 1);
        else pending++;
      }
    }
  };
  const trackDownshifts = (index: number, seconds: number, previousSeconds: number, packet: TelemetryPacket): void => {
    if (index === 0) maxRpm = packet.EngineMaxRpm;
    else queueDownshift(index, previousSeconds, packet);
    confirmDownshifts(index, seconds, packet);
  };

  const durationHistory: number[] = [];
  let hasWheelEvidence = !!options.ctx?.wheelStates;
  const liftCandidates: LiftCandidate[] = [];
  const liftRecoveries: LiftRecovery[] = [];
  const liftFrames: number[] = [];
  const liftWindows: [number, number][] = [];
  const rearSpinEvidence: boolean[] = [];
  const nearRearSpin = (index: number): boolean => {
    let nearby = 0;
    for (let frame = index; frame >= 0 && nearby <= 10 / 60 + 1e-9; frame--) {
      if (!(durationHistory[frame] > 0)) break;
      if (rearSpinEvidence[frame]) return true;
      nearby += durationHistory[frame];
    }
    return false;
  };
  const recordLift = (state: LiftRecovery) => {
    if (!state.spin) return;
    liftFrames.push(state.start);
    liftWindows.push([state.onset, state.recovered]);
  };
  /** Recovered lifts stay open for a sixth of a second so rear spin after the recovery still counts. */
  const settleLiftRecoveries = (seconds: number, rearSpin: boolean): void => {
    for (let pending = liftRecoveries.length - 1; pending >= 0; pending--) {
      const recovery = liftRecoveries[pending];
      const windowEnded = seconds <= 0 || recovery.postSeconds + seconds > 10 / 60 + 1e-9;
      if (!windowEnded) {
        recovery.spin ||= rearSpin;
        recovery.postSeconds += seconds;
      }
      if (windowEnded || recovery.postSeconds + 1e-9 >= 10 / 60) {
        recordLift(recovery);
        liftRecoveries.splice(pending, 1);
      }
    }
  };
  /** Drops expired candidates and returns the earliest one whose throttle has come back. */
  const takeRecoveredLift = (seconds: number, packet: TelemetryPacket, rearSpin: boolean): LiftCandidate | undefined => {
    let recovered: LiftCandidate | undefined;
    for (let pending = liftCandidates.length - 1; pending >= 0; pending--) {
      const state = liftCandidates[pending];
      state.spin ||= rearSpin;
      if (seconds <= 0 || packet.Brake > 25 || state.lookahead > 20 / 60 + 1e-9) {
        liftCandidates.splice(pending, 1);
      } else if (packet.Accel >= state.onsetAccel - 30) {
        if (!recovered || state.start < recovered.start) recovered = state;
        liftCandidates.splice(pending, 1);
      } else {
        state.lookahead += seconds;
      }
    }
    return recovered;
  };
  /** Finds the high-throttle frame within the last tenth of a second that this frame drops away from. */
  const findLiftOnset = (index: number, packet: TelemetryPacket): number => {
    let lookback = 0;
    for (let frame = index - 1; frame >= 0; frame--) {
      const before = telemetry[frame];
      if (durationHistory[frame] <= 0 || before.Brake > 25) break;
      lookback += durationHistory[frame];
      if (lookback > 0.1 + 1e-9) break;
      if (before.Accel > 180 && before.Accel - packet.Accel >= 60) return frame;
    }
    return -1;
  };
  const trackMicroLifts = (index: number, seconds: number, packet: TelemetryPacket, wheelState: AllWheelStates | undefined): void => {
    const rearSpin = hasRearSpin(wheelState);
    durationHistory[index] = seconds;
    rearSpinEvidence[index] = rearSpin;
    hasWheelEvidence ||= !!wheelState;
    settleLiftRecoveries(seconds, rearSpin);
    const recovered = takeRecoveredLift(seconds, packet, rearSpin);
    if (recovered) {
      liftCandidates.length = 0;
      liftRecoveries.push({
        start: recovered.start,
        onset: recovered.onset,
        recovered: index,
        postSeconds: seconds,
        spin: recovered.spin || rearSpin,
      });
      return;
    }
    if (!hasWheelEvidence || !(seconds > 0) || !(packet.Brake <= 25)) return;
    const onset = findLiftOnset(index, packet);
    if (onset < 0) return;
    liftCandidates.push({ start: index, onset, onsetAccel: telemetry[onset].Accel, lookahead: seconds, spin: nearRearSpin(index) });
  };

  const racingLine = (options.racingLine?.source === "track-data" || options.racingLine?.source === "generated") && options.racingLine.points.length >= 20
    ? options.racingLine.points : undefined;
  const noProjection: { direction: number; segment: number; offset?: number } = { direction: 0, segment: -1 };
  let previousLineSegment = -1;
  const lateEvents: [number, number][] = [];
  let geometricEvents = 0;
  let zoneGap = 0;
  /** The corner being braked for; set for as long as a braking zone is open. */
  let corner: CornerSummary | undefined;
  let corners: CornerSummary[] = [];
  const finishZone = () => {
    if (corner) corners.push(corner);
    corner = undefined;
    for (const summary of corners) {
      const useGeometry = summary.geometrySeconds + 1e-9 >= 10 / 60 &&
        summary.geometrySeconds >= summary.candidates * 0.5;
      const overlap = useGeometry ? summary.geometric : summary.fallback;
      if (overlap.longest + 1e-9 < 10 / 60) continue;
      lateEvents.push([overlap.onset, overlap.peak]);
      if (useGeometry) geometricEvents++;
    }
    corners = [];
    zoneGap = 0;
  };
  /** A change of turn direction inside one braking zone starts the next corner. */
  const cornerInDirection = (current: CornerSummary, index: number, direction: number): CornerSummary => {
    if (direction === 0 || direction === current.direction) return current;
    if (current.direction === 0) {
      current.direction = direction;
      return current;
    }
    corners.push(current);
    return makeCorner(index, direction);
  };
  const trackLateBraking = (
    index: number, seconds: number, previousSeconds: number, packet: TelemetryPacket, balance: SteerBalance | undefined,
  ): void => {
    if (previousSeconds <= 0) previousLineSegment = -1;
    const projected = racingLine
      ? projectRacingLinePacket(packet, racingLine, previousLineSegment)
      : noProjection;
    previousLineSegment = projected.segment;
    const braking = packet.Brake > 25;
    zoneGap = braking ? 0 : zoneGap + seconds;
    if (seconds <= 0 || zoneGap > 10 / 60 + 1e-9) {
      finishZone();
      return;
    }
    if (braking) corner ??= makeCorner(index, 0);
    if (!corner) return;
    corner = cornerInDirection(corner, index, projected.direction);
    addCornerSample(corner, index, seconds, packet, projected.offset, balance);
  };

  return {
    observe(index, seconds, previousSeconds, wheelState) {
      const packet = telemetry[index];
      const cornering = packet.Speed * 2.23694 >= 30 && Math.abs(packet.Steer) >= 15;
      const balance = cornering ? balanceForPacket(packet, physicalSlipAngles) : undefined;
      trackMicroLifts(index, seconds, packet, wheelState);
      trackBrakeDrag(index, seconds, packet);
      trackSteeringSawing(index, seconds, previousSeconds, packet);
      trackBalance(index, seconds, packet, balance);
      trackLateBraking(index, seconds, previousSeconds, packet, balance);
      trackKerbStrikes(index, seconds, previousSeconds, packet);
      trackDownshifts(index, seconds, previousSeconds, packet);
      previous = packet;
    },
    finish(ref?: AccelReference) {
      drag.finish();
      under.finish();
      over.finish();
      sawing.finish();
      kerbWithRumble.finish();
      kerbWithoutRumble.finish();
      finishZone();
      for (const recovery of liftRecoveries) recordLift(recovery);
      const lossRef = options.ctx?.ref ?? ref;
      const lossDt = options.ctx?.dt;
      const microLiftLoss = lossRef && lossDt
        ? reportableLoss(sumLosses(liftWindows.map(([start, end]) =>
          accelDeficitLoss(telemetry as TelemetryPacket[], lossDt, start, end, lossRef))))
        : undefined;
      const makeEvent = (id: string, label: string, severity: "info" | "warning" | "critical", detail: string, events: [number, number][], frames?: number[]): LapInsight | null =>
        events.length ? { id, category: "driving", severity, label, detail, occurrencePackets: events.map(([start]) => start), frameIndices: frames ?? midFrame(events) } : null;
      const dragEvents = drag.events;
      const dragTotal = drag.acceptedSeconds;
      const underEvents = under.events;
      const overEvents = over.events;
      const sawingEvents = sawing.events;
      const kerbEvents = hasRumble ? kerbWithRumble.events : kerbWithoutRumble.events;
      const results: OrderedInsight[] = [];
      appendInsights(results, INSIGHT_ORDER.brakeDrag, makeEvent("driving-brake-drag", "Brake Drag",
        dragTotal > 3 ? "critical" : dragTotal > 1 ? "warning" : "info",
        `Brake applied while on full throttle ${dragEvents.length} time${dragEvents.length > 1 ? "s" : ""} (${dragTotal.toFixed(1)}s total). Check foot position — resting on the brake pedal costs straight-line speed.`,
        dragEvents));
      appendInsights(results, INSIGHT_ORDER.downshiftOverRev, downshifts.length ? {
        id: "driving-downshift-over-rev", category: "driving",
        severity: downshifts.length >= 4 ? "warning" : "info",
        label: "Aggressive Downshifts",
        detail: `${downshifts.length} downshift${downshifts.length > 1 ? "s" : ""} spiked RPM near the limiter — shift down later to avoid engine-braking lockups`,
        frameIndices: downshifts, occurrencePackets: downshiftOnsets,
      } : null);
      appendInsights(results, INSIGHT_ORDER.lateBrakingOvershoot, lateEvents.length ? {
        id: "driving-late-braking-overshoot", category: "driving",
        severity: lateEvents.length >= 3 ? "warning" : "info",
        label: "Late Braking Overshoot",
        detail: `${lateEvents.length} corner${lateEvents.length > 1 ? "s" : ""} — ${geometricEvents === lateEvents.length
          ? "braking carried the car progressively outside the reference racing line"
          : geometricEvents === 0
            ? "still braking hard with heavy steering and front scrub"
            : `${geometricEvents} departed the reference racing line; the others combined hard braking, heavy steering and front scrub where geometry was unavailable`}. Brake earlier or release sooner to rotate.`,
        occurrencePackets: lateEvents.map(([start]) => start),
        frameIndices: lateEvents.map(([, peak]) => peak),
      } : null);
      appendInsights(results, INSIGHT_ORDER.understeerScrub, makeEvent("driving-understeer-scrub", "Understeer Scrub",
        underEvents.length >= 4 || under.acceptedSeconds > 3 ? "warning" : "info",
        `${underEvents.length} corner${underEvents.length > 1 ? "s" : ""} with sustained front scrub (${under.acceptedSeconds.toFixed(1)}s total) — slow entry slightly or open the steering to regain front grip`,
        underEvents));
      appendInsights(results, INSIGHT_ORDER.oversteerSlide, makeEvent("driving-oversteer-slide", "Oversteer Slide",
        overEvents.length >= 4 || over.acceptedSeconds > 3 ? "warning" : "info",
        `${overEvents.length} corner${overEvents.length > 1 ? "s" : ""} with sustained rear slip — reduce entry speed or feed throttle more progressively`,
        overEvents));
      appendInsights(results, INSIGHT_ORDER.steeringSawing, makeEvent("driving-steering-sawing", "Steering Sawing",
        sawingEvents.length >= 3 ? "warning" : "info",
        `${sawingEvents.length} zone${sawingEvents.length > 1 ? "s" : ""} of rapid steering corrections — smooth the inputs; sawing scrubs speed and unsettles the car`,
        sawingEvents));
      appendInsights(results, INSIGHT_ORDER.throttleMicroLifts, liftFrames.length >= 4 ? {
        id: "driving-throttle-micro-lifts", category: "driving",
        severity: liftFrames.length >= 8 ? "warning" : "info",
        label: "Throttle Micro-Lifts",
        detail: `${liftFrames.length} quick lifts under power with rear slip — feeding throttle more progressively beats stabbing and lifting`,
        frameIndices: liftFrames, occurrencePackets: liftWindows.map(([start]) => start),
        timeLossS: microLiftLoss,
      } : null);
      const kerbInsight = makeEvent("driving-kerb-riding", hasRumble ? "Hard Kerb Strikes" : "Suspension Spikes",
        hasRumble && kerbEvents.length >= 8 ? "warning" : "info",
        hasRumble
          ? `${kerbEvents.length} heavy kerb strikes — big compression spikes unsettle the car and can cost time or damage`
          : `${kerbEvents.length} suspension spike${kerbEvents.length === 1 ? "" : "s"}; kerb contact cannot be determined from suspension alone`,
        hasRumble && kerbEvents.length < 3 ? [] : kerbEvents);
      if (kerbInsight && !hasRumble) kerbInsight.evidenceSource = "inferred";
      appendInsights(results, INSIGHT_ORDER.kerbRiding, kerbInsight);
      return results;
    },
  };
}

export function detectBrakeDrag(telemetry: TelemetryPacket[]): LapInsight | null {
  return insightAt(runSelectedInsightScan(telemetry, createAdvancedDrivingScan(telemetry)), INSIGHT_ORDER.brakeDrag);
}

function balanceForPacket(packet: TelemetryPacket, physicalSlipAngles: boolean): SteerBalance {
  if (physicalSlipAngles) return steerBalance(packet);
  return steerBalanceFromSignals({
    speedMps: packet.Speed,
    accelerationX: packet.AccelerationX,
    yawRate: packet.AngularVelocityY,
  });
}

function hasSteeringRate(packet: TelemetryPacket, seconds: number, previousSeconds: number): boolean {
  return seconds > 0 && previousSeconds > 0 && Math.abs(packet.Steer) >= 15 && packet.Speed * 2.23694 >= 40;
}

function hasRearSpin(wheelState: AllWheelStates | undefined): boolean {
  return !!wheelState && (wheelState.rl.state === "spin" || wheelState.rr.state === "spin");
}

function touchesRumbleStrip(packet: TelemetryPacket): boolean {
  return packet.WheelOnRumbleStripFL > 0 || packet.WheelOnRumbleStripFR > 0 ||
    packet.WheelOnRumbleStripRL > 0 || packet.WheelOnRumbleStripRR > 0;
}

function makeCorner(start: number, direction: number): CornerSummary {
  return {
    direction, candidates: 0, geometrySeconds: 0, minimumOutside: Number.POSITIVE_INFINITY,
    geometric: { current: 0, start, longest: 0, onset: start, peak: start },
    fallback: { current: 0, start, longest: 0, onset: start, peak: start },
  };
}

function extendOverlap(run: OverlapRun, index: number, seconds: number, overlapping: boolean): void {
  if (!overlapping) {
    run.current = 0;
    return;
  }
  if (!run.current) run.start = index;
  run.current += seconds;
  if (run.current > run.longest) {
    run.longest = run.current;
    run.peak = index;
    run.onset = run.start;
  }
}

function brakesHardWhileTurning(packet: TelemetryPacket): boolean {
  return packet.Brake > 90 && Math.abs(packet.Steer) > 35 && packet.Speed * 2.23694 > 30;
}

/** Measures departure from the racing line, or front scrub where the car has no position on the line. */
function addCornerSample(
  corner: CornerSummary, index: number, seconds: number, packet: TelemetryPacket, offset: number | undefined, balance: SteerBalance | undefined,
): void {
  const candidate = brakesHardWhileTurning(packet);
  if (candidate) corner.candidates += seconds;
  if (offset === undefined) {
    corner.minimumOutside = Number.POSITIVE_INFINITY;
    extendOverlap(corner.geometric, index, seconds, false);
    extendOverlap(corner.fallback, index, seconds, candidate && balance?.state === "understeer" && balance.severity > 0.3);
    return;
  }
  if (candidate) corner.geometrySeconds += seconds;
  corner.minimumOutside = Math.min(corner.minimumOutside, offset);
  extendOverlap(corner.geometric, index, seconds, candidate &&
    offset > RACING_LINE_OUTSIDE_M && offset - corner.minimumOutside > RACING_LINE_GROWTH_M);
  extendOverlap(corner.fallback, index, seconds, false);
}

const RACING_LINE_OUTSIDE_M = 1.5;
const RACING_LINE_GROWTH_M = 1;
const RACING_LINE_MAX_PROJECTION_M = 12;
export function projectRacingLinePacket(
  packet: TelemetryPacket,
  racingLine: readonly LapPathPoint[],
  previousSegment: number,
): { offset?: number; signedLateral?: number; direction: number; segment: number } {
  const segmentCount = racingLine.length;
  const px = packet.PositionX;
  const pz = packet.PositionZ;
  if (segmentCount < 20 || !Number.isFinite(px) || !Number.isFinite(pz) || (px === 0 && pz === 0)) {
    return { direction: 0, segment: previousSegment };
  }
  let bestSegment = -1;
  let bestDistanceSquared = Number.POSITIVE_INFINITY;
  let bestProjectionX = 0;
  let bestProjectionZ = 0;
  let searchAll = previousSegment < 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const first = searchAll ? 0 : -16;
    const last = searchAll ? segmentCount - 1 : 256;
    for (let candidate = first; candidate <= last; candidate++) {
      const segment = searchAll ? candidate : previousSegment + candidate;
      const index = ((segment % segmentCount) + segmentCount) % segmentCount;
      const nextIndex = (index + 1) % segmentCount;
      const start = racingLine[index];
      const end = racingLine[nextIndex];
      const dx = end.x - start.x;
      const dz = end.z - start.z;
      const lengthSquared = dx * dx + dz * dz;
      if (!(lengthSquared > 0)) continue;
      const amount = Math.max(0, Math.min(1, ((px - start.x) * dx + (pz - start.z) * dz) / lengthSquared));
      const projectionX = start.x + dx * amount;
      const projectionZ = start.z + dz * amount;
      const distanceSquared = (px - projectionX) ** 2 + (pz - projectionZ) ** 2;
      if (distanceSquared >= bestDistanceSquared) continue;
      bestSegment = index;
      bestDistanceSquared = distanceSquared;
      bestProjectionX = projectionX;
      bestProjectionZ = projectionZ;
    }
    if (searchAll || bestDistanceSquared <= RACING_LINE_MAX_PROJECTION_M ** 2) break;
    searchAll = true;
  }
  if (bestSegment < 0 || bestDistanceSquared > RACING_LINE_MAX_PROJECTION_M ** 2) {
    return { direction: 0, segment: previousSegment };
  }
  const lookback = Math.min(12, Math.floor(segmentCount / 4));
  const before = racingLine[(bestSegment - lookback + segmentCount) % segmentCount];
  const start = racingLine[bestSegment];
  const end = racingLine[(bestSegment + 1) % segmentCount];
  const after = racingLine[(bestSegment + 1 + lookback) % segmentCount];
  const incomingX = start.x - before.x;
  const incomingZ = start.z - before.z;
  const outgoingX = after.x - end.x;
  const outgoingZ = after.z - end.z;
  const incomingLength = Math.hypot(incomingX, incomingZ);
  const outgoingLength = Math.hypot(outgoingX, outgoingZ);
  const tangentX = end.x - start.x;
  const tangentZ = end.z - start.z;
  const tangentLength = Math.hypot(tangentX, tangentZ);
  if (!(tangentLength > 0)) return { direction: 0, segment: bestSegment };
  const signedLateral = (tangentX * (pz - bestProjectionZ) - tangentZ * (px - bestProjectionX)) / tangentLength;
  const curvature = incomingLength > 0 && outgoingLength > 0
    ? (incomingX * outgoingZ - incomingZ * outgoingX) / (incomingLength * outgoingLength) : 0;
  const direction = Math.abs(curvature) < 0.015 ? 0 : Math.sign(curvature);
  return { signedLateral, offset: direction ? -direction * signedLateral : undefined, direction, segment: bestSegment };
}

export function detectDownshiftOverRev(telemetry: TelemetryPacket[]): LapInsight | null {
  return insightAt(runSelectedInsightScan(telemetry, createAdvancedDrivingScan(telemetry)), INSIGHT_ORDER.downshiftOverRev);
}

export function detectLateBrakingOvershoot(telemetry: TelemetryPacket[], physicalSlipAngles = true, racingLine?: RacingLineReference): LapInsight | null {
  return insightAt(runSelectedInsightScan(telemetry, createAdvancedDrivingScan(telemetry, { physicalSlipAngles, racingLine })), INSIGHT_ORDER.lateBrakingOvershoot);
}

export function detectUndersteerScrub(telemetry: TelemetryPacket[], physicalSlipAngles = true): LapInsight | null {
  return insightAt(runSelectedInsightScan(telemetry, createAdvancedDrivingScan(telemetry, { physicalSlipAngles })), INSIGHT_ORDER.understeerScrub);
}

export function detectOversteerSlide(telemetry: TelemetryPacket[], physicalSlipAngles = true): LapInsight | null {
  return insightAt(runSelectedInsightScan(telemetry, createAdvancedDrivingScan(telemetry, { physicalSlipAngles })), INSIGHT_ORDER.oversteerSlide);
}

export function detectSteeringSawing(telemetry: TelemetryPacket[]): LapInsight | null {
  return insightAt(runSelectedInsightScan(telemetry, createAdvancedDrivingScan(telemetry)), INSIGHT_ORDER.steeringSawing);
}

export function detectThrottleMicroLifts(telemetry: TelemetryPacket[], ctx?: TimeLossCtx): LapInsight | null {
  const state = createAdvancedDrivingScan(telemetry, { ctx });
  return insightAt(runSelectedInsightScan(telemetry, state, {
    durations: ctx?.dt,
    wheelStates: ctx?.wheelStates,
    ref: ctx?.ref,
  }), INSIGHT_ORDER.throttleMicroLifts);
}

export function detectKerbRiding(telemetry: TelemetryPacket[]): LapInsight | null {
  return insightAt(runSelectedInsightScan(telemetry, createAdvancedDrivingScan(telemetry)), INSIGHT_ORDER.kerbRiding);
}
