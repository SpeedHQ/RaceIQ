import { getGame } from "@raceiq/shared/games/registry";
import type { CarModelEnrichment } from "@raceiq/scene-3d/model-types";
import { steeringAngleRadians } from "@raceiq/scene-3d/wireframe-utils";
import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import type { SemanticLapTelemetry, SemanticReplayFrame } from "@raceiq/lap-replay-contracts";
import type { OpponentSemanticLapTelemetry } from "@raceiq/lap-replay-contracts";
import { collectReplaySamples, flagReplayMotion, hasTelemetryGap, measureReplayClock, replayGapSeconds, semanticFrameSource, spreadHeldDistance } from "../shared/prepare-samples";
import { isLapComplete, lapFrame, lapFrameCount, lapFramePose, lapSimulator, loadedStretchAt } from "./spectate-frames";
import { finiteNumber as number, frameValues, plainValues, type FrameValues } from "./spectate-values";
import type { RecordedSpectateLap, SpectateController, SpectateFrameSelection, SpectateLap, SpectatePose, SpectateReading, SpectateSample, SpectateSeekTransition, SpectateSnapshot, SpectateStretch } from "@raceiq/lap-replay-contracts";
import { calibratedProjection, resolveScenePoses, type TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
const OPPONENT_SAMPLE_GAP_SECONDS = 0.3;
function isOpponentReplay(replay: SpectateLap["replay"]): replay is OpponentSemanticLapTelemetry {
  return "opponentLapId" in replay;
}
function hasSourceAwareGap(previousTime: number, currentTime: number, opponent: boolean, maximumGapSeconds?: number): boolean {
  return opponent
    ? currentTime - previousTime > OPPONENT_SAMPLE_GAP_SECONDS + 0.001
    : hasTelemetryGap(previousTime, currentTime, maximumGapSeconds);
}
const SEGMENT_SEEK_DURATION_MS = 1200;
const WHOLE_LAP: SpectateStretch = { start: -Infinity, end: Infinity };
export type PlacedPose = NonNullable<SpectateSample["scenePose"]>;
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

export interface ComparisonAlignment {
  /** Whether the comparison follows this lap over more than one moment. */
  readonly aligned: boolean;
  /** Comparison distance at a moment of the lap; NaN outside what the comparison covers. */
  distanceAt(time: number, recorded: number, x: number | null, z: number | null): number;
}

/** Puts one lap of a comparison on the distances both laps share. */
export function alignToComparison(traces: ComparisonData["traces"], side: "a" | "b", maximumGapSeconds?: number): ComparisonAlignment {
  const elapsed = side === "a" ? traces.elapsedTimeA : traces.elapsedTimeB;
  const aligned: Array<{ time: number; distance: number; first: number; last: number }> = [];
  for (let index = 0; index < elapsed.length; index++) {
    const time = elapsed[index]!,
      distance = traces.distance[index]!;
    if (!Number.isFinite(time) || !Number.isFinite(distance)) continue;
    const previous = aligned.at(-1);
    if (!previous || time > previous.time) aligned.push({ time, distance, first: index, last: index });
    else if (time === previous.time) previous.last = index;
  }
  const positionX = side === "a" ? traces.positionXA : traces.positionXB;
  const positionZ = side === "a" ? traces.positionZA : traces.positionZB;
  const hasAlignedPath = positionX?.length === traces.distance.length && positionZ?.length === traces.distance.length;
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
  return {
    aligned: aligned.length > 1,
    distanceAt(time, recorded, x, z) {
      if (aligned.length === 0) return recorded;
      const next = lowerBound(aligned, time, (point) => point.time);
      const exact = aligned[next], before = aligned[next - 1];
      let distance = recorded;
      if (exact?.time === time) distance = exact.distance;
      else if (before && exact) distance = before.distance + ((exact.distance - before.distance) * (time - before.time)) / (exact.time - before.time);
      else if (aligned.length > 1) distance = NaN;
      return (x !== null && z !== null ? projectDistance(time, next, x, z) : null) ?? distance;
    },
  };
}

/** Whether distance only grows over the lap. Samples outside the comparison do not count against an aligned lap. */
export function measuresProgress(samples: readonly SpectateSample[], alignment?: ComparisonAlignment): boolean {
  let last = -Infinity, steps = 0;
  for (const { distance } of samples) {
    if (!Number.isFinite(distance)) {
      if (!alignment) return false;
      continue;
    }
    if (distance < last - 0.01) return false;
    if (distance > last) steps++;
    last = distance;
  }
  return steps > 1 && (alignment?.aligned ?? true);
}

/** Register native samples to aligned comparison path when supplied. */
export function prepareSpectateLap(replay: SemanticLapTelemetry | OpponentSemanticLapTelemetry, comparison?: ComparisonData, side: "a" | "b" = "a", options?: { preserveLapDistance: boolean }): RecordedSpectateLap {
  const opponent = isOpponentReplay(replay);
  const frames = semanticFrameSource(replay.envelopes);
  const maximumGapSeconds = opponent ? undefined : replayGapSeconds(frames.simulator, () => replay.envelopes.map((frame) => frame.observedAt.milliseconds));
  const alignment = comparison && alignToComparison(comparison.traces, side, maximumGapSeconds);
  const useObservedInterval = opponent && comparison === undefined && !options?.preserveLapDistance;
  const measured = measureReplayClock(frames);
  const collected = collectReplaySamples(frames, {
    clock: useObservedInterval ? { ...measured, origin: null } : measured,
    maximumGapSeconds: opponent ? OPPONENT_SAMPLE_GAP_SECONDS : maximumGapSeconds,
    ...(options?.preserveLapDistance ? { distanceOrigin: 0 } : {}),
  });
  let maxDistance = 0;
  for (const [index, time] of collected.time.entries()) {
    const frame = collected.frame[index]!;
    if (alignment) collected.distance[index] = alignment.distanceAt(time, collected.distance[index]!, frames.number("motion.position-x", frame), frames.number("motion.position-z", frame));
    if (Number.isFinite(collected.distance[index])) maxDistance = Math.max(maxDistance, collected.distance[index]!);
  }
  if (!alignment?.aligned) spreadHeldDistance(frames, collected);
  let firstReading = 0;
  const samples = collected.time.map((time, index): SpectateSample => {
    const last = collected.frame[index]!, frame = replay.envelopes[last]!;
    const previous = collected.frame[index - 1];
    // The lap's first frame can open two samples: one held at the line and one at its own time.
    if (previous !== undefined && previous !== last) firstReading = previous + 1;
    const ticks: Record<string, unknown>[] = [];
    for (let tick = firstReading; tick <= last; tick++) ticks.push(frameValues(replay.envelopes[tick]!));
    return { time, distance: collected.distance[index]!, run: collected.run[index]!, values: ticks.at(-1)!, frame, ...(ticks.length > 1 ? { inputTicks: ticks } : {}) };
  });
  const motion = frames.simulator === "f1-2025" ? flagReplayMotion(frames, collected) : undefined;
  const motionSamples = motion && samples.filter((_, index) => motion[index] === 1);
  return { samples, motionSamples, maximumGapSeconds, duration: samples.at(-1)?.time ?? 0, distance: maxDistance, hasProgress: measuresProgress(motionSamples ?? samples, alignment), replay };
}

const UNPLACED_CAR: PlacedPose = { x: 0, y: 0, z: 0, yaw: 0, source: "unplaced" };

/** iRacing records no world position, so without a track map or GPS a lap shown alone keeps its car visible at one fixed spot. */
export function placeSoloIRacingFrames(frames: readonly FrameValues[], projection: TrackProjection | null): (PlacedPose | null)[] {
  const poses = placeIRacingFrames([frames], projection)[0]!;
  return projection || poses.some((pose) => pose !== null) ? poses : poses.map(() => UNPLACED_CAR);
}

/** Poses of iRacing laps in one calibrated geographic frame, one per recorded frame of each lap. */
export function placeIRacingFrames(laps: readonly (readonly FrameValues[])[], projection: TrackProjection | null): (PlacedPose | null)[][] {
  const fixedProjection = projection?.calibration ? calibratedProjection(projection) : null;
  const frames = laps.map((lap) => lap.map((values) => ({ values, states: {}, freshness: {} })));
  const poses = resolveScenePoses("iracing", frames.flat(), fixedProjection);
  const anyMeasured = poses.some((pose) => pose?.source === "measured");
  let offset = 0;
  return frames.map((lapFrames) => {
    let lapPoses = poses.slice(offset, offset + lapFrames.length);
    offset += lapFrames.length;
    if (fixedProjection && anyMeasured && !lapPoses.some((pose) => pose?.source === "measured")) lapPoses = resolveScenePoses("iracing", lapFrames, fixedProjection);
    if (!fixedProjection && !anyMeasured && projection) lapPoses = resolveScenePoses("iracing", lapFrames, projection);
    return lapPoses.map((pose) => pose ? { ...pose, y: pose.y ?? 0 } : null);
  });
}

/** Resolve both iRacing laps in one calibrated geographic frame. */
export function placeIRacingSpectateLaps(laps: readonly [RecordedSpectateLap, RecordedSpectateLap], projection: TrackProjection | null): [RecordedSpectateLap, RecordedSpectateLap] {
  const poses = placeIRacingFrames(laps.map(recordedValues), projection);
  return [withScenePoses(laps[0], poses[0]!), withScenePoses(laps[1], poses[1]!)];
}

export function placeSoloIRacingLap(lap: RecordedSpectateLap, projection: TrackProjection | null): RecordedSpectateLap {
  return withScenePoses(lap, placeSoloIRacingFrames(recordedValues(lap), projection));
}

function recordedValues(lap: RecordedSpectateLap): FrameValues[] {
  return lap.replay.envelopes.map((frame) => frameValues(frame));
}

function withScenePoses(lap: RecordedSpectateLap, lapPoses: readonly (PlacedPose | null)[]): RecordedSpectateLap {
  const frameScenePoses = new Map(lap.replay.envelopes.map((frame, index) => [frame, lapPoses[index] ?? null] as const));
  return {
    ...lap,
    frameScenePoses,
    samples: lap.samples.map((sample) => ({
      ...sample, scenePose: sample.frame ? frameScenePoses.get(sample.frame) ?? null : null,
    })),
  };
}

function spectateSamplePose(sample: SpectateSample, opponent = false): SpectatePose | null {
  return sample.scenePose === undefined ? poseOf(sample.values, opponent && sample.frame?.simulator === "lmu") : sample.scenePose;
}
export function spectateSamplePosition(sample: SpectateSample): Pick<SpectatePose, "x" | "y" | "z"> | null {
  if (sample.scenePose !== undefined) return sample.scenePose?.source === "unplaced" ? null : sample.scenePose;
  const x = number(sample.values["motion.position-x"]), z = number(sample.values["motion.position-z"]);
  if (x === null || z === null) return null;
  const y = number(sample.values["motion.position-y"]);
  return { x, y: y ?? 0, z };
}

/** Vehicle sideslip estimate from ground-plane travel direction versus recorded heading. */
export function vehicleSideslipDegrees(lap: SpectateLap, time: number): number | null {
  if (!Number.isFinite(time) || lapSimulator(lap) !== "ams2") return null;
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
  if (lapSimulator(lap) !== "ams2" || !Number.isFinite(time)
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
interface SourcedReading {
  reading: SpectateReading;
  source?: SpectateSample;
}

function readLap(lap: SpectateLap, time: number, holdPose: boolean, opponent: boolean): SourcedReading | null {
  const samples = lap.samples,
    first = samples[0],
    last = samples.at(-1);
  if (!first || !last || time < first.time) return null;
  if (time > last.time) return holdPose ? { reading: { time: last.time, distance: Number.isFinite(last.distance) ? last.distance : null, pose: spectateSamplePose(last, opponent), values: {} } } : null;
  const index = lowerBound(samples, time, (sample) => sample.time);
  const right = samples[index]!;
  if (right.time === time) return { source: right, reading: { time, distance: Number.isFinite(right.distance) ? right.distance : null, pose: spectateSamplePose(right, opponent), values: plainValues(right.values), frameIndex: right.frameIndex } };
  const left = samples[index - 1];
if (!left || left.run !== right.run || hasSourceAwareGap(left.time, right.time, opponent, lap.maximumGapSeconds)) return null;
  const fraction = (time - left.time) / (right.time - left.time);
  const values: Record<string, unknown> = {};
  // Inherited channels count too: samples of a part read their columns through their prototype.
  for (const key in left.values) {
    const a = left.values[key],
      b = right.values[key];
    if (typeof a === "boolean" || key === "inputs.gear" || key === "fuel.ers-deploy-mode") values[key] = a;
    else if (key === "motion.yaw" || key === "motion.pitch" || key === "motion.roll") values[key] = interpolateAngle(a, b, fraction);
    else values[key] = interpolateShape(a, b, fraction);
  }
  const distance = Number.isFinite(left.distance) && Number.isFinite(right.distance) ? left.distance + (right.distance - left.distance) * fraction : null;
  return { source: left, reading: { time, distance, pose: interpolatePose(left, right, fraction, opponent), values, frameIndex: left.frameIndex } };
}

export function sampleLap(lap: SpectateLap, time: number, holdPose: boolean, opponent = isOpponentReplay(lap.replay)): SpectateReading | null {
  const read = readLap(lap, time, holdPose, opponent);
  return read && { ...read.reading, frame: read.source?.frame };
}

/** A reading without its source packet: laps in parts build a whole packet for every frame asked. */
export function sampleLapValues(lap: SpectateLap, time: number): SpectateReading | null {
  return readLap(lap, time, false, isOpponentReplay(lap.replay))?.reading ?? null;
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

function showSelectedFrame(reading: SpectateReading, lap: SpectateLap, { index, values }: SpectateFrameSelection): void {
  const frame = lapFrame(lap, index);
  if (!frame) return;
  const showsFrame = reading.frameIndex === undefined ? reading.frame === frame : reading.frameIndex === index;
  if (!showsFrame) reading.distance = null;
  reading.frame = frame;
  if (lap.parts) reading.frameIndex = index;
  reading.values = values;
  const placed = lapFramePose(lap, index);
  reading.pose = placed === undefined ? poseOf(values, isOpponentReplay(lap.replay) && frame.simulator === "lmu") : placed;
  reading.exactFrame = true;
}

/** The sample a recorded frame belongs to: the first one at or after it, or the last of the lap when `reached` is false. */
function sampleOfFrame(lap: SpectateLap, frame: SemanticReplayFrame, frameIndex: number): { sample: SpectateSample; reached: boolean; exact: boolean } {
  const { samples } = lap;
  const index = lap.parts
    ? lowerBound(samples, frameIndex, (sample) => sample.frameIndex ?? Infinity)
    : lowerBound(samples, frame.sequence, (sample) => sample.frame?.sequence ?? Infinity);
  const sample = samples[Math.min(index, samples.length - 1)]!;
  return { sample, reached: index < samples.length, exact: lap.parts ? sample.frameIndex === frameIndex : sample.frame === frame };
}

export function createSpectateSampler(a: SpectateLap, b: SpectateLap | null) {
  const bProgress = b ? progressIndex(b) : [];
  const opponentB = b !== null && isOpponentReplay(b.replay);
  const arrivalB = (distance: number) => arrivalAt(bProgress, distance, opponentB, b?.maximumGapSeconds);
  const readLap = (lap: SpectateLap, side: "a" | "b", target: number, holdPose: boolean, selectedFrame: SpectateFrameSelection | null) => {
    if (!loadedStretchAt(lap, Math.min(target, lap.duration))) return null;
    const reading = sampleLap(lap, target, holdPose);
    if (reading && lap.motionSamples) Object.assign(reading, sampleMotion(lap.motionSamples, target, holdPose, isOpponentReplay(lap.replay), lap.maximumGapSeconds));
    if (reading && selectedFrame?.side === side && selectedFrame.time === target) showSelectedFrame(reading, lap, selectedFrame);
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
  let duration = Math.max(a.duration, b?.duration ?? 0);
  const listeners = new Set<() => void>();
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
    telemetryRevision = 0,
    seekGeneration = 0;
  let raf = 0,
    previousFrame: number | null = null;
  let transition: SpectateSeekTransition | null = null;
  let snapshot: SpectateSnapshot;
  let selectedFrame: SpectateFrameSelection | null = null;
  // A frame asked for before its part arrived; the cursor waits near it and lands on it once loaded.
  let pendingFrame: number | null = null;
  // Lap B can be longer than a complete lap A; the clock then runs on past the end of A.
  const stretchUnderCursor = () => isLapComplete(a) ? WHOLE_LAP : loadedStretchAt(a, time);
  const playableUntil = () => Math.min(duration, stretchUnderCursor()?.end ?? time);
  const isWaiting = () => {
    if (transition) return false;
    const end = stretchUnderCursor()?.end;
    return end === undefined || (playing && time >= end && end < duration);
  };
  const timeAt = (now: number) => {
    if (!active || disposed) return time;
    return spectateTimeAt(now, time, playableUntil(), speed, playing ? previousFrame : null, transition);
  };
  const publish = () => {
    generation++;
    snapshot = { time, duration, playing, waiting: isWaiting(), speed, positionLock, canLock, seeking: transition !== null, generation, seekGeneration, telemetryRevision, ...sampler.read(time, positionLock, selectedFrame) };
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
      previousFrame = playing && isWaiting() ? null : now;
      publish();
    }
    if ((playing && !isWaiting()) || transition) raf = requestAnimationFrame(frame);
  };
  const start = () => {
    if (!disposed && !raf && active && ((playing && !isWaiting()) || transition)) raf = requestAnimationFrame(frame);
  };
  const seekTo = (target: number, immediate: boolean, from = timeAt(performance.now()), selection: SpectateFrameSelection | null = null) => {
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const stretch = stretchUnderCursor();
    pendingFrame = null;
    // The camera cannot glide through a part of the lap that is not loaded.
    if (immediate || reduced || !stretch || target < stretch.start || target > stretch.end) {
      stop();
      time = target;
    } else {
      time = from;
      transition = { from, to: target, start: performance.now() };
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
  /** Replay time at which position lock shows this sample of B; null when the lock would show another moment. */
  const lockedTimeOf = ({ distance, time: sampleTime }: SpectateSample): number | null => {
    if (!Number.isFinite(distance)) return null;
    const nativeTime = sampler.arrivalB(distance);
    if (nativeTime === null || Math.abs(nativeTime - sampleTime) > 0.001) return null;
    return arrivalAt(aProgress, distance, isOpponentReplay(a.replay), a.maximumGapSeconds);
  };
  /** Moves the cursor to a recorded frame. False when that frame is not loaded. */
  const selectFrame = (side: "a" | "b", lap: SpectateLap, frameIndex: number): boolean => {
    const frame = lapFrame(lap, frameIndex);
    if (!frame || lap.samples.length === 0) return false;
    const { sample, reached, exact } = sampleOfFrame(lap, frame, frameIndex);
    if (reached && !exact) positionLock = false;
    const lockedTime = side === "b" && positionLock ? lockedTimeOf(sample) : null;
    if (side === "b" && lockedTime === null) positionLock = false;
    time = Math.max(0, Math.min(duration, lockedTime ?? sample.time));
    if (reached) selectedFrame = { side, time: sample.time, index: frameIndex, values: exact ? plainValues(sample.values) : frameValues(frame) };
    return true;
  };
  publish();
  return {
    updateTelemetry(nextA, nextB) {
      if (a === nextA && b === nextB) return;
      const wasWaiting = isWaiting();
      a = nextA;
      b = nextB;
      telemetryRevision++;
      if (a.parts) {
        duration = Math.max(a.duration, b?.duration ?? 0);
        time = Math.min(time, duration);
      }
      aProgress = progressIndex(a);
      sampler = createSpectateSampler(a, b);
      if (selectedFrame) {
        const lap = selectedFrame.side === "a" ? a : b;
        const frame = lap ? lapFrame(lap, selectedFrame.index) : undefined;
        selectedFrame = frame ? { ...selectedFrame, values: frameValues(frame) } : null;
      }
      if (pendingFrame !== null && selectFrame("a", a, pendingFrame)) {
        pendingFrame = null;
        seekGeneration++;
      }
      if (playing && wasWaiting && !isWaiting()) {
        previousFrame = performance.now();
        start();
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
      playableUntil: playableUntil(),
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
      playing = true;
      previousFrame = isWaiting() ? null : performance.now();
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
      pendingFrame = null;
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
      if (!lap || disposed || !Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= lapFrameCount(lap)) return;
      if (lap.parts && !lap.parts.frameAt(frameIndex)) {
        stop();
        const range = lap.parts.source.list.parts.find(({ firstFrame, frameCount }) => frameIndex < firstFrame + frameCount)!;
        time = range.startSeconds + (range.endSeconds - range.startSeconds) * (frameIndex - range.firstFrame) / range.frameCount;
        pendingFrame = frameIndex;
      } else {
        const from = timeAt(performance.now());
        stop();
        if (!selectFrame(side, lap, frameIndex)) return;
        const target = time, selection = selectedFrame;
        time = from;
        seekGeneration++;
        seekTo(target, immediate, from, selection);
        return;
      }
      seekGeneration++;
      publish();
      start();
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
