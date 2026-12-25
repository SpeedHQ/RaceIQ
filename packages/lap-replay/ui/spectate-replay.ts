import { getGame } from "@raceiq/shared/games/registry";
import type { CarModelEnrichment } from "@raceiq/scene-3d/model-types";
import { steeringAngleRadians } from "@raceiq/scene-3d/wireframe-utils";
import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import { findCarriedLapFrames } from "@raceiq/analysis-core/racing/laps/lap-clock";
import type { SemanticLapTelemetry, SemanticReplayFrame } from "@raceiq/lap-replay-contracts";
import type { OpponentSemanticLapTelemetry } from "@raceiq/lap-replay-contracts";
import { hasTelemetryGap, recordedTelemetryGapSeconds } from "./telemetry-gap";
import type { SpectateController, SpectateFrameSelection, SpectateLap, SpectatePose, SpectateReading, SpectateSample, SpectateSeekTransition, SpectateSnapshot } from "@raceiq/lap-replay-contracts";
import { calibratedProjection, resolveScenePoses, type TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
const OPPONENT_SAMPLE_GAP_SECONDS = 0.3;
const AC_EVO_LAP_CLOCK_JITTER_SECONDS = 0.25;
function isOpponentReplay(replay: SemanticLapTelemetry | OpponentSemanticLapTelemetry): replay is OpponentSemanticLapTelemetry {
  return "opponentLapId" in replay;
}
function hasSourceAwareGap(previousTime: number, currentTime: number, opponent: boolean, maximumGapSeconds?: number): boolean {
  return opponent
    ? currentTime - previousTime > OPPONENT_SAMPLE_GAP_SECONDS + 0.001
    : hasTelemetryGap(previousTime, currentTime, maximumGapSeconds);
}
const SEGMENT_SEEK_DURATION_MS = 1200;
export const AMS2_POLO_APPROXIMATE_GEOMETRY = {
  halfWheelbase: 2.552 / 2,
  halfFrontTrack: 1.5 / 2,
  halfRearTrack: 1.483 / 2,
} as const;
export const AMS2_POLO_GEOMETRY_DISCLOSURE = "Estimated geometry uses road-going Volkswagen Polo proxy dimensions (wheelbase 2.552 m, front track 1.500 m, rear track 1.483 m), from https://www.vw.com.na/wp-content/uploads/2024/09/2024-polo-spec-sheet-1-2.pdf. Not verified for AMS2 TSI Cup or game physics.";
export interface WheelSlipGeometry {
  model: Pick<CarModelEnrichment, "halfWheelbase" | "halfFrontTrack" | "halfRearTrack">;
  estimated: boolean;
}
export function resolveWheelSlipGeometry(
  gameId: string,
  carId: string | undefined,
  exact: Pick<CarModelEnrichment, "halfWheelbase" | "halfFrontTrack" | "halfRearTrack"> | undefined,
) {
  if (exact && [exact.halfWheelbase, exact.halfFrontTrack, exact.halfRearTrack].every(value => Number.isFinite(value) && value > 0)) {
    return { model: exact, estimated: false };
  }
  return gameId === "ams2" && carId === "325487790"
    ? { model: AMS2_POLO_APPROXIMATE_GEOMETRY, estimated: true }
    : undefined;
}
const number = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const validEntry = (value: SemanticReplayFrame["values"][number]) => (value.state == null || value.state === "ok") && (value.freshness == null || value.freshness === "fresh");
function numericShape(value: unknown): unknown {
  if (number(value) !== null) return value;
  if (Array.isArray(value)) return value.every(item => item === null || Number.isFinite(item)) ? value : value.map(numericShape);
  if (value && typeof value === "object") {
    const values = value as Record<string, unknown>;
    for (const key in values) {
      if (Object.hasOwn(values, key) && values[key] !== null && !Number.isFinite(values[key])) {
        return Object.fromEntries(Object.entries(values).map(([key, item]) => [key, numericShape(item)]));
      }
    }
    return value;
  }
  return null;
}
function frameValues(frame: SemanticReplayFrame, entries: [string, unknown][] = []): Record<string, unknown> {
  entries.length = frame.values.length;
  for (let i = 0; i < frame.values.length; i++) {
    const entry = frame.values[i]!;
    const pair = entries[i] ??= ["", null];
    pair[0] = entry.semanticId;
    pair[1] = validEntry(entry) ? (typeof entry.value === "boolean" || entry.semanticId === "fuel.ers-deploy-mode" ? entry.value : numericShape(entry.value)) : null;
  }
  return Object.fromEntries(entries);
}
function interpolateAngle(left: unknown, right: unknown, fraction: number): number | null {
  const a = number(left), b = number(right);
  return a === null || b === null ? null : a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * fraction;
}
function interpolateShape(left: unknown, right: unknown, fraction: number): unknown {
  const a = number(left),
    b = number(right);
  if (a !== null && b !== null) return a + (b - a) * fraction;
  if (Array.isArray(left) && Array.isArray(right) && left.length === right.length) return left.map((value, index) => interpolateShape(value, right[index], fraction));
  if (left && right && typeof left === "object" && typeof right === "object" && !Array.isArray(left) && !Array.isArray(right)) {
    const other = right as Record<string, unknown>;
    return Object.fromEntries(Object.entries(left).map(([key, value]) => [key, interpolateShape(value, other[key], fraction)]));
  }
  return null;
}
function lowerBound<T>(items: readonly T[], target: number, value: (item: T) => number): number {
  let lo = 0,
    hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (value(items[mid]!) < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Some simulators refresh lap distance far slower than position (LMU: 5 Hz against 100 Hz), so the raw
// value holds for ~9 m and then jumps. Spread each held step along the driven path between refreshes.
function spreadHeldDistance(samples: SpectateSample[]): void {
  let start = 0;
  for (let next = 1; next < samples.length; next++) {
    const anchor = samples[start]!, sample = samples[next]!;
    if (sample.run !== anchor.run || !Number.isFinite(anchor.distance)) { start = next; continue; }
    if (sample.distance === anchor.distance) continue;
    if (next - start > 1 && Number.isFinite(sample.distance)) spreadSpan(samples, start, next);
    start = next;
  }
}

function drivenPath(samples: SpectateSample[], start: number, end: number): number[] {
  const path = [0];
  for (let i = start + 1; i <= end; i++) {
    const a = spectateSamplePosition(samples[i - 1]!), b = spectateSamplePosition(samples[i]!);
    path.push(path.at(-1)! + (a && b ? Math.hypot(b.x - a.x, b.z - a.z) : 0));
  }
  return path;
}

function spreadSpan(samples: SpectateSample[], start: number, next: number): void {
  const anchor = samples[start]!, sample = samples[next]!;
  const path = drivenPath(samples, start, next);
  const total = path.at(-1)!, span = sample.distance - anchor.distance, duration = sample.time - anchor.time;
  for (let i = start + 1; i < next; i++) {
    const fraction = total > 0 ? path[i - start]! / total : (samples[i]!.time - anchor.time) / duration;
    samples[i] = { ...samples[i]!, distance: anchor.distance + span * fraction };
  }
}

/** Register native samples to aligned comparison path when supplied. */
export function prepareSpectateLap(replay: SemanticLapTelemetry | OpponentSemanticLapTelemetry, comparison?: ComparisonData, side: "a" | "b" = "a", options?: { preserveLapDistance: boolean }): SpectateLap {
  // iRacing live captures can briefly stall between otherwise contiguous SDK samples.
  // Interpolate bounded stalls for playback; longer outages remain explicit gaps.
  const maximumGapSeconds = !isOpponentReplay(replay) && replay.envelopes[0]?.simulator === "iracing"
    ? 0.25
    : !isOpponentReplay(replay) && replay.envelopes[0]?.simulator === "ams2"
      ? recordedTelemetryGapSeconds(replay.envelopes.map(frame => frame.observedAt.milliseconds))
      : undefined;
  const traces = comparison?.traces;
  const elapsed = traces ? (side === "a" ? traces.elapsedTimeA : traces.elapsedTimeB) : [];
  const aligned: Array<{ time: number; distance: number; first: number; last: number }> = [];
  for (let index = 0; index < elapsed.length; index++) {
    const time = elapsed[index]!,
      distance = traces!.distance[index]!;
    if (!Number.isFinite(time) || !Number.isFinite(distance)) continue;
    const previous = aligned.at(-1);
    if (!previous || time > previous.time) aligned.push({ time, distance, first: index, last: index });
    else if (time === previous.time) previous.last = index;
  }
  const positionX = traces ? (side === "a" ? traces.positionXA : traces.positionXB) : undefined;
  const positionZ = traces ? (side === "a" ? traces.positionZA : traces.positionZB) : undefined;
  const hasAlignedPath = !!traces && positionX?.length === traces.distance.length && positionZ?.length === traces.distance.length;
  const projectDistance = (time: number, index: number, x: number, z: number): number | null => {
    if (!hasAlignedPath || aligned.length < 2) return null;
    let first = Math.max(0, Math.min(aligned.length - 2, index - 1));
    let last = Math.min(aligned.length - 1, index);
    while (first > 0 && !hasTelemetryGap(aligned[first - 1]!.time, time, maximumGapSeconds)) first--;
    while (last + 1 < aligned.length && !hasTelemetryGap(time, aligned[last + 1]!.time, maximumGapSeconds)) last++;
    let bestError = Infinity, bestDistance: number | null = null, tolerance = 0;
    for (let segment = aligned[first]!.first; segment < aligned[last]!.last; segment++) {
      const ax = positionX[segment]!, az = positionZ[segment]!;
      const dx = positionX[segment + 1]! - ax, dz = positionZ[segment + 1]! - az;
      const lengthSquared = dx * dx + dz * dz;
      if (!(lengthSquared > 0) || !Number.isFinite(lengthSquared)) continue;
      const fraction = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / lengthSquared));
      const error = (x - ax - fraction * dx) ** 2 + (z - az - fraction * dz) ** 2;
      if (error < bestError) {
        bestError = error;
        const span = traces.distance[segment + 1]! - traces.distance[segment]!;
        bestDistance = traces.distance[segment]! + fraction * span;
        tolerance = Math.max(0.25, span);
      }
    }
    // Reject unrelated coordinate frames; never fit or offset either racing line.
    return bestError <= tolerance * tolerance ? bestDistance : null;
  };
  const readNumber = (frame: SemanticReplayFrame, id: string) => {
    const entry = frame.values.find((item) => item.semanticId === id);
    return entry && validEntry(entry) ? number(entry.value) : null;
  };
  const firstObserved = replay.envelopes.find((frame) => Number.isFinite(frame.observedAt.milliseconds))?.observedAt;
  const useObservedInterval = isOpponentReplay(replay) && comparison === undefined && !options?.preserveLapDistance;
  // A lap split at the line can open with frames still on the previous lap's clock.
  const carried = findCarriedLapFrames(replay.envelopes[0]?.simulator, replay.envelopes, frame => readNumber(frame, "timing.current-lap"), frame => readNumber(frame, "timing.last-lap"));
  const lapClock = replay.envelopes.map((frame, index) => {
    const native = readNumber(frame, "timing.current-lap");
    return native !== null && carried && index < carried.count ? native - carried.lineClock : native;
  });
  let clockAdvances = false,
    previousNative: number | null = null;
  for (const native of lapClock) {
    if (native !== null && previousNative !== null && native > previousNative + 0.001) {
      clockAdvances = true;
      break;
    }
    if (native !== null) previousNative = native;
  }
  // Carried frames already read seconds since the line, so the lap clock is the replay clock.
  let nativeOrigin: number | null = carried && clockAdvances && !useObservedInterval ? 0 : null;
  for (const [index, frame] of (nativeOrigin === null && clockAdvances && !useObservedInterval ? replay.envelopes : []).entries()) {
    const native = lapClock[index]!;
    if (native === null || native < 0) continue;
    const observedElapsed = firstObserved && frame.observedAt.domain === firstObserved.domain ? (frame.observedAt.milliseconds - firstObserved.milliseconds) / 1000 : 0;
    nativeOrigin = native - Math.max(0, observedElapsed);
    break;
  }
  let traveledOrigin: number | null = null,
    previousTime = -Infinity,
    run = 0,
    maxDistance = 0;
  const samples: SpectateSample[] = [];
  const entries: [string, unknown][] = [];
  let previousSequence: number | null = null;
  for (const [frameIndex, frame] of replay.envelopes.entries()) {
    const sourceGap = frame.simulator === "lmu" && previousSequence !== null && frame.sequence > previousSequence + 1;
    if (sourceGap || (frame.simulator === "lmu" && previousSequence !== null && frame.sequence <= previousSequence)) run++;
    previousSequence = frame.sequence;
    const native = lapClock[frameIndex]!;
    const observed = firstObserved && frame.observedAt.domain === firstObserved.domain ? (frame.observedAt.milliseconds - firstObserved.milliseconds) / 1000 : null;
    let time = useObservedInterval ? observed : native !== null && native >= 0 && nativeOrigin !== null ? native - nativeOrigin : observed;
    // AC EVO can briefly report an older lap-clock reading within the same lap.
    // Keep the native clock used by Compare while coalescing these backward ticks.
    if (frame.simulator === "ac-evo" && time !== null && native !== null && native >= 0 && nativeOrigin !== null
      && time < previousTime && previousTime - time <= AC_EVO_LAP_CLOCK_JITTER_SECONDS) {
      time = previousTime;
    }
    if (time === null || !Number.isFinite(time) || time < 0) {
      run++;
      continue;
    }
    // A reset starts another lap/interval. Do not splice it into this recording.
    if (time < previousTime - 0.001) break;
if (hasSourceAwareGap(previousTime, time, isOpponentReplay(replay), maximumGapSeconds)) run++;
    const values = frameValues(frame, entries);
    const traveled = number(values["timing.distance-traveled"]);
    let distance = NaN;
    const index = lowerBound(aligned, time, (point) => point.time);
    const exact = aligned[index], before = aligned[index - 1];
    if (traces && exact?.time === time) distance = exact.distance;
    else if (traces && before && exact) distance = before.distance + ((exact.distance - before.distance) * (time - before.time)) / (exact.time - before.time);
    else if (aligned.length < 2 && traveled !== null) {
      if (options?.preserveLapDistance) distance = traveled;
      else {
        if (traveledOrigin === null) traveledOrigin = traveled;
        distance = traveled - traveledOrigin;
      }
    }
    const x = number(values["motion.position-x"]), z = number(values["motion.position-z"]);
    if (x !== null && z !== null) distance = projectDistance(time, index, x, z) ?? distance;
    if (Number.isFinite(distance)) maxDistance = Math.max(maxDistance, distance);
    const sample = { time, distance, run, values, frame };
    // Coalesced ticks replace the same instant, without creating a zero interval. Their readings stay in arrival
    // order on `inputTicks`; they were published after this instant's clock tick and before the next one.
    const previous = samples.at(-1);
    if (previous?.time === time) samples[samples.length - 1] = { ...sample, inputTicks: [...(previous.inputTicks ?? [previous.values]), values] };
    else samples.push(sample);
    previousTime = time;
  }
  // The first carried frame was sampled just past the line; hold its pose from the crossing at t=0.
  const firstSample = samples[0];
  if (carried && firstSample && firstSample.time > 0) samples.unshift({ ...firstSample, time: 0 });
  if (aligned.length < 2) spreadHeldDistance(samples);
  // F1 lap-data and motion arrive independently. A held pose on a new lap tick
  // is not a stop: retain its telemetry, but interpolate motion to the next update.
  const motionSamples = replay.envelopes[0]?.simulator === "f1-2025" ? samples.filter((sample, index) => {
    const previous = samples[index - 1];
    if (!previous || index === samples.length - 1 || previous.run !== sample.run || !poseOf(sample.values) || !poseOf(previous.values) || !(Number(sample.values["motion.speed"]) > 0) || !(Number(previous.values["motion.speed"]) > 0)) return true;
    return ["motion.position-x", "motion.position-y", "motion.position-z", "motion.yaw"].some((key) => sample.values[key] !== previous.values[key]);
  }) : undefined;
  let lastDistance = -Infinity,
    progressCount = 0,
    monotonic = true,
    trustworthy = true;
  for (const sample of motionSamples ?? samples) {
    if (!Number.isFinite(sample.distance)) { trustworthy = false; continue; }
    if (sample.distance < lastDistance - 0.01) monotonic = false;
    if (sample.distance > lastDistance) progressCount++;
    lastDistance = sample.distance;
  }
  return { samples, motionSamples, maximumGapSeconds, duration: samples.at(-1)?.time ?? 0, distance: maxDistance, hasProgress: monotonic && progressCount > 1 && (traces ? aligned.length > 1 : trustworthy), replay };
}

/** Resolve both iRacing laps in one calibrated geographic frame. */
export function placeIRacingSpectateLaps(laps: readonly [SpectateLap, SpectateLap], projection: TrackProjection | null): [SpectateLap, SpectateLap] {
  const fixedProjection = projection?.calibration ? calibratedProjection(projection) : null;
  const frames = laps.flatMap((lap) => lap.replay.envelopes.map((frame) => ({ values: frameValues(frame), states: {}, freshness: {} })));
  const poses = resolveScenePoses("iracing", frames, fixedProjection);
  const anyMeasured = poses.some((pose) => pose?.source === "measured");
  let offset = 0;
  const place = (lap: SpectateLap): SpectateLap => {
    const start = offset;
    offset += lap.replay.envelopes.length;
    let lapPoses = poses.slice(start, offset);
    if (fixedProjection && anyMeasured && !lapPoses.some(pose => pose?.source === "measured")) {
      lapPoses = resolveScenePoses("iracing", frames.slice(start, offset), fixedProjection);
    }
    if (!fixedProjection && !anyMeasured && projection) {
      const framesForLap = frames.slice(start, offset);
      lapPoses = resolveScenePoses("iracing", framesForLap, projection);
    }
    const frameScenePoses = new Map(lap.replay.envelopes.map((frame, index) => {
      const pose = lapPoses[index];
      return [frame, pose ? { ...pose, y: pose.y ?? 0 } : null] as const;
    }));
    return {
      ...lap,
      frameScenePoses,
      samples: lap.samples.map((sample) => ({
        ...sample, scenePose: sample.frame ? frameScenePoses.get(sample.frame) ?? null : null,
      })),
    };
  };
  return [place(laps[0]), place(laps[1])];
}

export function spectateSamplePose(sample: SpectateSample, opponent = false): SpectatePose | null {
  return sample.scenePose === undefined ? poseOf(sample.values, opponent && sample.frame?.simulator === "lmu") : sample.scenePose;
}
export function spectateSamplePosition(sample: SpectateSample): Pick<SpectatePose, "x" | "y" | "z"> | null {
  if (sample.scenePose !== undefined) return sample.scenePose;
  const x = number(sample.values["motion.position-x"]), z = number(sample.values["motion.position-z"]);
  if (x === null || z === null) return null;
  const y = number(sample.values["motion.position-y"]);
  return { x, y: y ?? 0, z };
}

/** Vehicle sideslip estimate from ground-plane travel direction versus recorded heading. */
export function vehicleSideslipDegrees(lap: SpectateLap, time: number): number | null {
  if (!Number.isFinite(time) || lap.replay.envelopes[0]?.simulator !== "ams2") return null;
  const samples = lap.samples;
  const right = lowerBound(samples, time, sample => sample.time);
  const leftIndex = right < samples.length && samples[right]!.time === time ? Math.max(0, right - 1) : right - 1;
  const a = samples[leftIndex], b = samples[leftIndex + 1];
  if (!a || !b || a.run !== b.run || !(b.time > a.time) || b.time - a.time > (lap.maximumGapSeconds ?? 0.1) || time < a.time || time > b.time) return null;
  const ax = number(a.values["motion.position-x"]), az = number(a.values["motion.position-z"]);
  const bx = number(b.values["motion.position-x"]), bz = number(b.values["motion.position-z"]);
  const yawA = number(a.values["motion.yaw"]), yawB = number(b.values["motion.yaw"]);
  if (ax === null || az === null || bx === null || bz === null || yawA === null || yawB === null) return null;
  const dt = b.time - a.time, vx = (bx - ax) / dt, vz = (bz - az) / dt;
  if (!Number.isFinite(vx) || !Number.isFinite(vz) || Math.hypot(vx, vz) < 1.5) return null;
  const fraction = (time - a.time) / dt;
  const yawDelta = Math.atan2(Math.sin(yawB - yawA), Math.cos(yawB - yawA));
  const yaw = yawA + yawDelta * fraction;
  const forward = vx * Math.sin(yaw) + vz * Math.cos(yaw);
  const lateralRight = vx * Math.cos(yaw) - vz * Math.sin(yaw);
  const degrees = Math.atan2(lateralRight, forward) * 180 / Math.PI;
  return Number.isFinite(degrees) ? degrees : null;
}

/** Estimate wheel slip from adjacent native replay poses; unavailable spans stay unavailable. */
export function estimateWheelSlipAngles(
  lap: SpectateLap,
  time: number,
  model: Pick<CarModelEnrichment, "halfWheelbase" | "halfFrontTrack" | "halfRearTrack">,
): [number | null, number | null, number | null, number | null] {
  const unavailable: [null, null, null, null] = [null, null, null, null];
  if (lap.replay.envelopes[0]?.simulator !== "ams2" || !Number.isFinite(time)
    || !Number.isFinite(model.halfWheelbase) || model.halfWheelbase <= 0
    || !Number.isFinite(model.halfFrontTrack) || model.halfFrontTrack <= 0
    || !Number.isFinite(model.halfRearTrack) || model.halfRearTrack <= 0) return unavailable;
  const samples = lap.samples;
  const index = lowerBound(samples, time, sample => sample.time);
  const exact = index < samples.length && samples[index]!.time === time;
  const previous = samples[index - 1];
  const current = exact ? samples[index] : undefined;
  const next = exact ? samples[index + 1] : samples[index];
  const earlier = exact ? current : previous;
  const later = next;
  if (!earlier || !later || earlier.run !== later.run || time < earlier.time || time > later.time) return unavailable;
  const dt = later.time - earlier.time;
  if (!(dt > 0) || !Number.isFinite(dt) || hasTelemetryGap(earlier.time, later.time, lap.maximumGapSeconds)) return unavailable;
  const fraction = (time - earlier.time) / dt;
  const speedA = number(earlier.values["motion.speed"]), speedB = number(later.values["motion.speed"]);
  const yawA = number(earlier.values["motion.yaw"]), yawB = number(later.values["motion.yaw"]);
  const xA = number(earlier.values["motion.position-x"]), xB = number(later.values["motion.position-x"]);
  const zA = number(earlier.values["motion.position-z"]), zB = number(later.values["motion.position-z"]);
  const steerA = number(earlier.values["inputs.steer"]), steerB = number(later.values["inputs.steer"]);
  if (speedA === null || speedB === null || speedA < 1 || speedB < 1 || yawA === null || yawB === null
    || xA === null || xB === null || zA === null || zB === null || steerA === null || steerB === null) return unavailable;
  const currentYaw = yawA + Math.atan2(Math.sin(yawB - yawA), Math.cos(yawB - yawA)) * fraction;
  const currentSteer = steerA + (steerB - steerA) * fraction;
  const steer = index < samples.length && samples[index]!.time === time
    ? number(samples[index]!.values["inputs.steer"]) : currentSteer;
  if (steer === null) return unavailable;
  const adapter = getGame("ams2");
  const steering = steeringAngleRadians(steer, adapter);
  // In the AMS2 world frame, physical right is (-cos(yaw), sin(yaw)).
  const wheelOffsets: [number, number][] = [
    [model.halfWheelbase, model.halfFrontTrack], [model.halfWheelbase, -model.halfFrontTrack],
    [-model.halfWheelbase, model.halfRearTrack], [-model.halfWheelbase, -model.halfRearTrack],
  ];
  const wheelVelocity = ([forwardOffset, rightOffset]: [number, number]) => {
    const wheelPosition = (x: number, z: number, yaw: number) => [
      x + forwardOffset * Math.sin(yaw) + rightOffset * Math.cos(yaw),
      z + forwardOffset * Math.cos(yaw) - rightOffset * Math.sin(yaw),
    ];
    const [ax, az] = wheelPosition(xA, zA, yawA);
    const [bx, bz] = wheelPosition(xB, zB, yawB);
    return [(bx - ax) / dt, (bz - az) / dt];
  };
  const result = wheelOffsets.map(([forwardOffset, rightOffset], wheel) => {
    const velocity = wheelVelocity([forwardOffset, rightOffset]);
    // World heading increases leftward; canonical steering is right-positive.
    const wheelYaw = currentYaw - (wheel < 2 ? steering : 0);
    const forward = velocity[0]! * Math.sin(wheelYaw) + velocity[1]! * Math.cos(wheelYaw);
    const lateral = velocity[0]! * Math.cos(wheelYaw) - velocity[1]! * Math.sin(wheelYaw);
    return Number.isFinite(forward) && Number.isFinite(lateral) && Math.hypot(forward, lateral) >= 1
      ? Math.atan2(lateral, forward) : null;
  });
  return result as [number | null, number | null, number | null, number | null];
}
function poseOf(values: Readonly<Record<string, unknown>>, opponent = false): SpectatePose | null {
  const x = number(values["motion.position-x"]),
    z = number(values["motion.position-z"]),
    yaw = number(values["motion.yaw"]);
  if (x === null || z === null || yaw === null) return null;
  const pose: SpectatePose = { x, y: opponent ? 0 : number(values["motion.position-y"]) ?? 0, z, yaw };
  const pitch = number(values["motion.pitch"]), roll = number(values["motion.roll"]);
  if (pitch !== null) pose.pitch = pitch;
  if (roll !== null) pose.roll = roll;
  return pose;
}
function interpolatePose(left: SpectateSample, right: SpectateSample, fraction: number, opponent = false): SpectatePose | null {
  const a = spectateSamplePose(left, opponent), b = spectateSamplePose(right, opponent);
  if (!a || !b) return null;
  const pose: SpectatePose = {
    x: a.x + (b.x - a.x) * fraction,
    y: a.y + (b.y - a.y) * fraction,
    z: a.z + (b.z - a.z) * fraction,
    yaw: a.yaw + Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw)) * fraction,
  };
  const pitch = interpolateAngle(a.pitch, b.pitch, fraction), roll = interpolateAngle(a.roll, b.roll, fraction);
  if (pitch !== null) pose.pitch = pitch;
  if (roll !== null) pose.roll = roll;
  return pose;
}
export function sampleMotion(samples: readonly SpectateSample[], time: number, holdPose: boolean, opponent = false, maximumGapSeconds?: number): Pick<SpectateReading, "pose" | "distance"> {
  const first = samples[0], last = samples.at(-1);
  if (!first || !last || time < first.time) return { pose: null, distance: null };
  if (time > last.time) return { pose: holdPose ? spectateSamplePose(last, opponent) : null, distance: holdPose && Number.isFinite(last.distance) ? last.distance : null };
  const index = lowerBound(samples, time, (sample) => sample.time), right = samples[index]!;
  if (right.time === time) return { pose: spectateSamplePose(right, opponent), distance: Number.isFinite(right.distance) ? right.distance : null };
  const left = samples[index - 1];
  if (!left || left.run !== right.run || hasSourceAwareGap(left.time, right.time, opponent, maximumGapSeconds)) return { pose: null, distance: null };
  const fraction = (time - left.time) / (right.time - left.time);
  const pose = interpolatePose(left, right, fraction, opponent);
  if (!pose) return { pose: null, distance: null };
  return {
    pose,
    distance: Number.isFinite(left.distance) && Number.isFinite(right.distance) ? left.distance + (right.distance - left.distance) * fraction : null,
  };
}
export function sampleLap(lap: SpectateLap, time: number, holdPose: boolean, opponent = isOpponentReplay(lap.replay)): SpectateReading | null {
  const samples = lap.samples,
    first = samples[0],
    last = samples.at(-1);
  if (!first || !last || time < first.time) return null;
  if (time > last.time) return holdPose ? { time: last.time, distance: Number.isFinite(last.distance) ? last.distance : null, pose: spectateSamplePose(last, opponent), values: {} } : null;
  const index = lowerBound(samples, time, (sample) => sample.time);
  const right = samples[index]!;
  if (right.time === time) return { time, distance: Number.isFinite(right.distance) ? right.distance : null, pose: spectateSamplePose(right, opponent), values: right.values, frame: right.frame };
  const left = samples[index - 1];
if (!left || left.run !== right.run || hasSourceAwareGap(left.time, right.time, opponent, lap.maximumGapSeconds)) return null;
  const fraction = (time - left.time) / (right.time - left.time);
  const values: Record<string, unknown> = {};
  for (const key of Object.keys(left.values)) {
    const a = left.values[key],
      b = right.values[key];
    if (typeof a === "boolean" || key === "inputs.gear" || key === "fuel.ers-deploy-mode") values[key] = a;
    else if (key === "motion.yaw" || key === "motion.pitch" || key === "motion.roll") values[key] = interpolateAngle(a, b, fraction);
    else values[key] = interpolateShape(a, b, fraction);
  }
  const distance = Number.isFinite(left.distance) && Number.isFinite(right.distance) ? left.distance + (right.distance - left.distance) * fraction : null;
  return { time, distance, pose: interpolatePose(left, right, fraction, opponent), values, frame: left.frame };
}

/** Equal-distance samples retain plateau departure; lowerBound still finds earliest arrival. */
function progressIndex(lap: SpectateLap): readonly SpectateSample[] {
  const index: SpectateSample[] = [];
  for (const sample of lap.motionSamples ?? lap.samples) {
    if (!Number.isFinite(sample.distance) || (index.length && sample.distance < index.at(-1)!.distance)) continue;
    index.push(sample);
  }
  return index;
}
function arrivalAt(index: readonly SpectateSample[], distance: number, opponent = false, maximumGapSeconds?: number): number | null {
  const first = index[0],
    last = index.at(-1);
  if (!first || !last || distance < first.distance || distance > last.distance) return null;
  const found = lowerBound(index, distance, (sample) => sample.distance),
    right = index[found]!;
  if (right.distance === distance) return right.time;
  const left = index[found - 1];
if (!left || left.run !== right.run || hasSourceAwareGap(left.time, right.time, opponent, maximumGapSeconds)) return null;
  return left.time + ((right.time - left.time) * (distance - left.distance)) / (right.distance - left.distance);
}

export function createSpectateSampler(a: SpectateLap, b: SpectateLap | null) {
  const bProgress = b ? progressIndex(b) : [];
  const opponentB = b !== null && isOpponentReplay(b.replay);
  const arrivalB = (distance: number) => arrivalAt(bProgress, distance, opponentB, b?.maximumGapSeconds);
  const readLap = (lap: SpectateLap, side: "a" | "b", target: number, holdPose: boolean, selectedFrame: SpectateFrameSelection | null) => {
    const reading = sampleLap(lap, target, holdPose);
    if (reading && lap.motionSamples) Object.assign(reading, sampleMotion(lap.motionSamples, target, holdPose, isOpponentReplay(lap.replay), lap.maximumGapSeconds));
    if (reading && selectedFrame?.side === side && selectedFrame.time === target) {
      const frame = lap.replay.envelopes[selectedFrame.index];
      if (!frame) return reading;
      if (reading.frame !== frame) reading.distance = null;
      reading.frame = frame;
      reading.values = selectedFrame.values;
      reading.pose = lap.frameScenePoses?.has(frame)
        ? lap.frameScenePoses.get(frame) ?? null
        : poseOf(selectedFrame.values, isOpponentReplay(lap.replay) && frame.simulator === "lmu");
      reading.exactFrame = true;
    }
    return reading;
  };
  const read = (target: number, positionLock: boolean, selectedFrame: SpectateFrameSelection | null, holdPose = true) => {
    const ra = readLap(a, "a", target, holdPose, selectedFrame);
    if (!b) return { a: ra, b: null };
    const bTime = !positionLock ? target : ra?.distance == null ? null : arrivalB(ra.distance);
    return { a: ra, b: bTime === null ? null : readLap(b, "b", bTime, holdPose, selectedFrame) };
  };
  const readFrame = (snapshot: SpectateSnapshot, time: number, selectedFrame: SpectateFrameSelection | null) =>
    time === snapshot.time ? snapshot : { ...snapshot, time, ...read(time, snapshot.positionLock, selectedFrame) };
  return { arrivalB, read, readFrame };
}

export function spectateTimeAt(now: number, time: number, duration: number, speed: number, frameAnchor: number | null, transition: SpectateSeekTransition | null): number {
  if (transition) {
    const progress = Math.min(1, Math.max(0, (now - transition.start) / SEGMENT_SEEK_DURATION_MS));
    const eased = progress < 0.5 ? 4 * progress * progress * progress : 1 - Math.pow(-2 * progress + 2, 3) / 2;
    return progress === 1 ? transition.to : transition.from + (transition.to - transition.from) * eased;
  }
  return frameAnchor !== null ? Math.min(duration, time + (Math.max(0, now - frameAnchor) / 1000) * speed) : time;
}

export interface HydratableSpectateController extends SpectateController {
  updateTelemetry(a: SpectateLap, b: SpectateLap | null): void;
}

/** One demand-driven driver owns clock, transition, play intent, and subscribers. */
export function createSpectateController(a: SpectateLap, b: SpectateLap | null, initialDistance?: number, fpsCap: number | (() => number) = 30): HydratableSpectateController {
  const duration = Math.max(a.duration, b?.duration ?? 0),
    listeners = new Set<() => void>();
  let aProgress = progressIndex(a);
  let sampler = createSpectateSampler(a, b);
  const canLock = !!b && a.hasProgress && b.hasProgress;
  let time = initialDistance == null ? 0 : (arrivalAt(aProgress, initialDistance, isOpponentReplay(a.replay), a.maximumGapSeconds) ?? 0),
    playing = false,
    speed = 1,
    positionLock = canLock,
    active = false,
    disposed = false,
    generation = 0,
    seekGeneration = 0;
  let raf = 0,
    previousFrame: number | null = null;
  let transition: SpectateSeekTransition | null = null;
  let snapshot: SpectateSnapshot;
  let selectedFrame: SpectateFrameSelection | null = null;
  const timeAt = (now: number) => {
    if (!active || disposed) return time;
    return spectateTimeAt(now, time, duration, speed, playing ? previousFrame : null, transition);
  };
  const publish = () => {
    generation++;
    snapshot = { time, duration, playing, speed, positionLock, canLock, seeking: transition !== null, generation, seekGeneration, ...sampler.read(time, positionLock, selectedFrame) };
    for (const listener of listeners) listener();
  };
  const cancelFrame = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    previousFrame = null;
  };
  const stop = () => {
    cancelFrame();
    selectedFrame = null;
    transition = null;
  };
  const frame = (now: number) => {
    raf = 0;
    if (disposed || !active || (typeof document !== "undefined" && document.hidden)) return;
    const cap = typeof fpsCap === "function" ? fpsCap() : fpsCap;
    const interval = 1000 / (Number.isFinite(cap) && cap > 0 ? cap : 60);
    if (previousFrame === null || now - previousFrame >= interval - 0.5) {
      time = timeAt(now);
      if (transition) {
        if (now - transition.start >= SEGMENT_SEEK_DURATION_MS) transition = null;
      } else if (playing && time >= duration) {
        playing = false;
      }
      previousFrame = now;
      publish();
    }
    if (playing || transition) raf = requestAnimationFrame(frame);
  };
  const start = () => {
    if (!disposed && !raf && active && (playing || transition)) raf = requestAnimationFrame(frame);
  };
  const seekTo = (target: number, immediate: boolean, selection: SpectateFrameSelection | null = null) => {
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (immediate || reduced) {
      stop();
      time = target;
    } else {
      const now = performance.now();
      time = timeAt(now);
      transition = { from: time, to: target, start: now };
    }
    selectedFrame = selection;
    publish();
    start();
  };
  const visibility = () => {
    if (document.hidden) {
      time = timeAt(performance.now());
      playing = false;
      stop();
      publish();
    }
  };
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", visibility);
  publish();
  return {
    updateTelemetry(nextA, nextB) {
      if (a === nextA && b === nextB) return;
      a = nextA;
      b = nextB;
      aProgress = progressIndex(a);
      sampler = createSpectateSampler(a, b);
      if (selectedFrame) {
        const frame = (selectedFrame.side === "a" ? a : b)?.replay.envelopes[selectedFrame.index];
        selectedFrame = frame ? { ...selectedFrame, values: frameValues(frame) } : null;
      }
      publish();
    },
    getSnapshot: () => snapshot,
    getFrameSnapshot: (now) => sampler.readFrame(snapshot, timeAt(now), selectedFrame),
    getPlaybackUpdate: () => ({
      snapshot,
      frameAnchor: active && !disposed && playing ? previousFrame : null,
      transition: active && !disposed ? transition : null,
      selectedFrame,
    }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    play: () => {
      if (disposed || !active || playing) return;
      if (time >= duration) time = 0;
      previousFrame = performance.now();
      playing = true;
      start();
      publish();
    },
    pause: () => {
      time = timeAt(performance.now());
      playing = false;
      stop();
      publish();
    },
    scrub: (target) => {
      stop();
      if (Number.isFinite(target)) {
        time = Math.max(0, Math.min(duration, target));
        seekGeneration++;
      }
      publish();
      start();
    },
    seekDistance: (distance, immediate = false) => {
const target = arrivalAt(aProgress, distance, isOpponentReplay(a.replay), a.maximumGapSeconds);
      if (target === null || disposed) return;
      seekGeneration++;
      seekTo(target, immediate);
    },
    seekFrame: (side, frameIndex, immediate = true) => {
      const lap = side === "a" ? a : b;
      if (!lap) return;
      const frame = lap.replay.envelopes[frameIndex];
      if (!frame || lap.samples.length === 0 || disposed) return;
      const index = lowerBound(lap.samples, frame.sequence, (sample) => sample.frame?.sequence ?? Infinity);
      const sample = lap.samples[Math.min(index, lap.samples.length - 1)]!;
      let target = sample.time;
      if (index < lap.samples.length && sample.frame !== frame) positionLock = false;
      if (side === "b" && positionLock) {
const alignedTime = Number.isFinite(sample.distance) ? arrivalAt(aProgress, sample.distance, isOpponentReplay(a.replay), a.maximumGapSeconds) : null;
        const nativeTime = Number.isFinite(sample.distance) ? sampler.arrivalB(sample.distance) : null;
        if (alignedTime === null || nativeTime === null || Math.abs(nativeTime - sample.time) > 0.001) positionLock = false;
        else target = alignedTime;
      }
      seekGeneration++;
      const selection = index < lap.samples.length
        ? { side, time: sample.time, index: frameIndex, values: sample.frame === frame ? sample.values : frameValues(frame) }
        : null;
      seekTo(Math.max(0, Math.min(duration, target)), immediate, selection);
    },
    setSpeed: (value) => {
      if (Number.isFinite(value) && value > 0) {
        const now = performance.now();
        time = timeAt(now);
        if (previousFrame !== null) previousFrame = now;
        speed = value;
      }
      publish();
    },
    setPositionLock: (locked) => {
      positionLock = locked && canLock;
      publish();
    },
    setActive: (value) => {
      if (!value) time = timeAt(performance.now());
      active = value;
      if (!active) {
        playing = false;
        stop();
      } else start();
      publish();
    },
    dispose: () => {
      disposed = true;
      playing = false;
      stop();
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", visibility);
      listeners.clear();
    },
    sample: (target, holdPose = false) => sampler.read(target, positionLock, selectedFrame, holdPose),
  };
}
