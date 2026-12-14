import { frameDt } from "@raceiq/analysis-core/racing/analysis/laps/frame-time";
import { envelopeInsufficiency, envelopeLimits, fitGripEnvelope, type GripLapInput } from "@raceiq/analysis-core/racing/analysis/laps/grip-envelope";
import { fittingMask, wheelsOutside } from "@raceiq/analysis-core/racing/analysis/laps/track-excursions";
import type { GameId } from "@raceiq/shared/games/ids";
import { cornerKey } from "@raceiq/shared/racing/tracks/keys";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import {
  cornerTargets,
  linePhases,
  minimumCurvatureLine,
  speedProfile,
  type CornerTargets,
  type MinCurvatureLine,
  type MinCurvatureOptions,
  type SpeedProfile,
  type VehicleLimits,
} from "@raceiq/shared/racing/tracks/racing-line";
import {
  GripEnvelopeSchema,
  PersonalRacingLineSchema,
  type CornerTarget,
  type PersonalRacingLine,
  type RacingLineBasisScope,
} from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { PERSONAL_LINE_CANDIDATES, type RacingLineApproach } from "./approaches";
import { offsetPercentile, projectOntoLine, type LineProjection } from "./compare";

export interface RacingLineBuildInput {
  gameId: GameId;
  lapIds: number[];
  lapSetHash: string;
  basisScope: RacingLineBasisScope;
  algorithmVersion: number;
  telemetry: TelemetryPacket[][];
  leftEdge: Point[];
  rightEdge: Point[];
  pitLane: Point[] | null;
  segments: NamedSegment[];
}

const COORDINATE_MISMATCH_METRES = 8;
const LONG_TRACK_STATIONS = 6000;
const CAR_MARGIN = 1.2;
const CORNER_GAIN_TRIALS = [0, 0.5, 1, 2] as const;
const MIN_LAP_TIME_IMPROVEMENT = 0.005;
const MAX_EXIT_GAIN_SOLVES = 40;

export const CONFIDENCE_MIN_CLEAN_PASSES = 2;
export const CONFIDENCE_ABSOLUTE_TOLERANCE_SECONDS = 0.05;
export const CONFIDENCE_RELATIVE_TOLERANCE = 0.02;

export type CornerConfidence = NonNullable<CornerTarget["confidence"]>;

export interface ZonePassFrame {
  distance: number;
  elapsed: number;
  masked: boolean;
}

export interface ZonePass {
  clean: boolean;
  time: number | null;
}

interface CandidateSolution {
  approach: RacingLineApproach;
  options: MinCurvatureOptions;
  line: MinCurvatureLine;
  profile: SpeedProfile;
}

interface ExitGainZone {
  start: number;
  end: number;
  gain: number;
}

function solveCandidate(approach: RacingLineApproach, leftEdge: Point[], rightEdge: Point[], spacing: number, limits: VehicleLimits): CandidateSolution {
  const options: MinCurvatureOptions = { spacing, margin: CAR_MARGIN, ...approach.options(limits) };
  const line = minimumCurvatureLine(leftEdge, rightEdge, options);
  const profile = speedProfile(line.points, limits);
  return { approach, options, line, profile };
}

function pickCandidate(leftEdge: Point[], rightEdge: Point[], spacing: number, limits: VehicleLimits): CandidateSolution {
  let best: CandidateSolution | undefined;
  for (const approach of PERSONAL_LINE_CANDIDATES) {
    const candidate = solveCandidate(approach, leftEdge, rightEdge, spacing, limits);
    if (!best || candidate.profile.lapTime < best.profile.lapTime) best = candidate;
  }
  return best!;
}

function risingSpeedAhead(profile: SpeedProfile): Float64Array {
  const n = profile.speed.length;
  const ahead = new Float64Array(n);
  for (let k = 2 * n - 1; k >= 0; k--) {
    const i = k % n, j = (i + 1) % n;
    const step = j === 0 ? profile.length - profile.distance[i] : profile.distance[j] - profile.distance[i];
    ahead[i] = profile.speed[j] > profile.speed[i] ? step + ahead[j] : 0;
  }
  return ahead;
}

function refineExitGains(candidate: CandidateSolution, leftEdge: Point[], rightEdge: Point[], spacing: number, limits: VehicleLimits): { line: MinCurvatureLine; profile: SpeedProfile } {
  const targets = cornerTargets(candidate.profile, limits);
  if (targets.length === 0 || candidate.profile.length <= 0) return { line: candidate.line, profile: candidate.profile };
  const length = candidate.profile.length;
  const winnerCosts = candidate.options.costs;
  const initialGain = winnerCosts?.exitGain ?? 0;
  const zones: ExitGainZone[] = targets.map((target) => ({
    start: target.brakeAt / length,
    end: target.fullThrottleAt / length,
    gain: initialGain,
  }));
  const ahead = risingSpeedAhead(candidate.profile);
  const order = targets
    .map((target, index) => ({ index, accelerationAhead: ahead[target.apexIndex] }))
    .sort((a, b) => b.accelerationAhead - a.accelerationAhead || a.index - b.index);
  const baseOptions: MinCurvatureOptions = { ...candidate.options, spacing, margin: CAR_MARGIN };
  const baseCosts = {
    limits,
    speedExponent: winnerCosts?.speedExponent,
    lengthWeight: winnerCosts?.lengthWeight,
    lengthWhereGripSpare: winnerCosts?.lengthWhereGripSpare,
  };
  const gainAt = (fraction: number) => {
    const normalized = fraction < 0 || fraction >= 1 ? ((fraction % 1) + 1) % 1 : fraction;
    for (let i = 0; i < zones.length; i++) {
      const zone = zones[i];
      const inside = zone.start <= zone.end
        ? normalized >= zone.start && normalized <= zone.end
        : normalized >= zone.start || normalized <= zone.end;
      if (inside) return zone.gain;
    }
    return 0;
  };
  let bestLine = candidate.line;
  let bestProfile = candidate.profile;
  let bestTime = candidate.profile.lapTime;
  let solves = 0;
  for (const { index } of order) {
    const zone = zones[index];
    let currentGain = zone.gain;
    for (const trialGain of CORNER_GAIN_TRIALS) {
      if (trialGain === currentGain) continue;
      if (solves >= MAX_EXIT_GAIN_SOLVES) return { line: bestLine, profile: bestProfile };
      zone.gain = trialGain;
      solves++;
      const trialLine = minimumCurvatureLine(leftEdge, rightEdge, { ...baseOptions, costs: { ...baseCosts, exitGainAt: gainAt } });
      const trialProfile = speedProfile(trialLine.points, limits);
      if (trialProfile.lapTime < bestTime - MIN_LAP_TIME_IMPROVEMENT) {
        bestLine = trialLine;
        bestProfile = trialProfile;
        bestTime = trialProfile.lapTime;
        currentGain = trialGain;
      } else {
        zone.gain = currentGain;
      }
    }
  }
  return { line: bestLine, profile: bestProfile };
}

function round(value: number, digits: number): number {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function polylineLength(points: readonly Point[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  return total;
}

function segmentKeyAt(segments: readonly NamedSegment[], fraction: number): string | null {
  const corners = segments.filter((segment) => segment.type === "corner" && segment.number !== undefined);
  if (corners.length === 0) return null;
  const wraps = (segment: NamedSegment) => segment.startFrac > segment.endFrac;
  const containing = corners.find((segment) => wraps(segment)
    ? fraction >= segment.startFrac || fraction <= segment.endFrac
    : fraction >= segment.startFrac && fraction <= segment.endFrac);
  const gap = (segment: NamedSegment) => {
    const middle = ((segment.startFrac + segment.endFrac + (wraps(segment) ? 1 : 0)) / 2) % 1;
    const apart = Math.abs(middle - fraction);
    return Math.min(apart, 1 - apart);
  };
  const chosen = containing ?? corners.reduce((best, segment) => (gap(segment) < gap(best) ? segment : best));
  return cornerKey([chosen.number!, ...(chosen.covers ?? [])]);
}

interface KeptLap {
  packets: TelemetryPacket[];
  exclude: Uint8Array;
  pit: Uint8Array;
}

function prepareTelemetry(telemetry: TelemetryPacket[][], corridor: Parameters<typeof wheelsOutside>[1]) {
  const inputs: GripLapInput[] = [];
  const kept: KeptLap[] = [];
  let frames = 0, offTrack = 0;
  for (const packets of telemetry) {
    const wheels = wheelsOutside(packets, corridor);
    const exclude = fittingMask(wheels, frameDt(packets));
    inputs.push({ packets, exclude });
    kept.push({ packets, exclude, pit: wheels.pit });
    frames += exclude.length;
    for (const flag of exclude) offTrack += flag;
  }
  return { inputs, kept, used: frames - offTrack, offTrack };
}

function collectOffsets(kept: readonly KeptLap[], projections: readonly LineProjection[]) {
  const offsets: number[] = [];
  for (let lapIndex = 0; lapIndex < kept.length; lapIndex++) {
    const lap = kept[lapIndex]!;
    const projection = projections[lapIndex]!;
    for (let i = 0; i < projection.offset.length; i++) {
      if (!lap.pit[i] && Number.isFinite(projection.offset[i])) offsets.push(projection.offset[i]);
    }
  }
  return offsets;
}

function wrapDistance(value: number, length: number): number {
  const wrapped = value % length;
  return wrapped < 0 ? wrapped + length : wrapped;
}

export function zoneProfileTime(
  profile: Pick<SpeedProfile, "distance" | "speed" | "length">,
  start: number,
  end: number,
): number {
  const n = profile.distance.length;
  if (n < 2 || !(profile.length > 0)) return 0;
  const distance = new Float64Array(n + 1);
  const time = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) distance[i] = profile.distance[i]!;
  distance[n] = profile.length;
  for (let i = 1; i < n; i++) {
    const span = distance[i]! - distance[i - 1]!;
    time[i] = time[i - 1]! + span / Math.max(1, (profile.speed[i]! + profile.speed[i - 1]!) / 2);
  }
  time[n] = time[n - 1]! + (distance[n]! - distance[n - 1]!) / Math.max(1, (profile.speed[0]! + profile.speed[n - 1]!) / 2);

  const timeAt = (raw: number): number => {
    const at = wrapDistance(raw, profile.length);
    let low = 0;
    let high = n;
    while (low + 1 < high) {
      const mid = (low + high) >> 1;
      if (distance[mid]! <= at) low = mid;
      else high = mid;
    }
    const span = distance[low + 1]! - distance[low]!;
    return span > 0 ? time[low]! + ((time[low + 1]! - time[low]!) * (at - distance[low]!)) / span : time[low]!;
  };

  const zoneStart = wrapDistance(start, profile.length);
  const zoneEnd = wrapDistance(end, profile.length);
  const zoneLength = zoneEnd > zoneStart ? zoneEnd - zoneStart : zoneEnd < zoneStart ? profile.length - zoneStart + zoneEnd : 0;
  if (!(zoneLength > 0)) return 0;
  if (zoneStart + zoneLength < profile.length) return timeAt(zoneStart + zoneLength) - timeAt(zoneStart);
  return time[n]! - timeAt(zoneStart) + timeAt(zoneStart + zoneLength - profile.length);
}

export function measureZonePass(
  frames: readonly ZonePassFrame[],
  lineLength: number,
  lapPeriod: number,
  zoneStart: number,
  zoneEnd: number,
): ZonePass | null {
  const n = frames.length;
  if (n < 2 || !(lineLength > 0) || !(lapPeriod > 0)) return null;
  const start = wrapDistance(zoneStart, lineLength);
  const end = wrapDistance(zoneEnd, lineLength);
  const zoneLength = end > start ? end - start : end < start ? lineLength - start + end : 0;
  if (!(zoneLength > 0)) return null;
  const inZone = (raw: number): boolean => {
    const distance = wrapDistance(raw, lineLength);
    return end > start ? distance >= start && distance <= end : distance >= start || distance <= end;
  };
  for (const frame of frames) {
    if (frame.masked && inZone(frame.distance)) return { clean: false, time: null };
  }

  const path = new Float64Array(n);
  let previousRaw = wrapDistance(frames[0]!.distance, lineLength);
  let position = previousRaw;
  path[0] = position;
  for (let i = 1; i < n; i++) {
    const raw = wrapDistance(frames[i]!.distance, lineLength);
    let step = raw - previousRaw;
    if (step > lineLength / 2) step -= lineLength;
    else if (step < -lineLength / 2) step += lineLength;
    if (step > 0) position += step;
    path[i] = position;
    previousRaw = raw;
  }

  const firstPosition = path[0]!;
  const lastPosition = path[n - 1]!;
  const firstElapsed = frames[0]!.elapsed;
  const lastElapsed = frames[n - 1]!.elapsed;
  const timeWithinCycle = (at: number): number => {
    if (at <= firstPosition) {
      const previousPosition = lastPosition - lineLength;
      const previousTime = lastElapsed - lapPeriod;
      const span = firstPosition - previousPosition;
      return span > 0 ? previousTime + ((firstElapsed - previousTime) * (at - previousPosition)) / span : firstElapsed;
    }
    if (at >= lastPosition) {
      const nextPosition = firstPosition + lineLength;
      const nextTime = firstElapsed + lapPeriod;
      const span = nextPosition - lastPosition;
      return span > 0 ? lastElapsed + ((nextTime - lastElapsed) * (at - lastPosition)) / span : lastElapsed;
    }
    let low = 0;
    let high = n - 1;
    while (low + 1 < high) {
      const mid = (low + high) >> 1;
      if (path[mid]! <= at) low = mid;
      else high = mid;
    }
    const span = path[high]! - path[low]!;
    if (!(span > 0)) return frames[low]!.elapsed;
    return frames[low]!.elapsed + ((frames[high]!.elapsed - frames[low]!.elapsed) * (at - path[low]!)) / span;
  };

  const timeAt = (unwrapped: number): number => {
    let cycles = Math.floor((unwrapped - firstPosition) / lineLength);
    let within = unwrapped - cycles * lineLength;
    if (within < firstPosition) {
      within += lineLength;
      cycles--;
    } else if (within >= firstPosition + lineLength) {
      within -= lineLength;
      cycles++;
    }
    return timeWithinCycle(within) + cycles * lapPeriod;
  };

  let startPosition = start;
  while (startPosition < firstPosition) startPosition += lineLength;
  while (startPosition - lineLength >= firstPosition) startPosition -= lineLength;
  const endPosition = startPosition + zoneLength;
  const time = timeAt(endPosition) - timeAt(startPosition);
  return { clean: true, time: Number.isFinite(time) && time > 0 ? time : null };
}

export function cornerConfidence(cleanPassTimes: readonly number[], modelTime: number): CornerConfidence {
  if (cleanPassTimes.length < CONFIDENCE_MIN_CLEAN_PASSES) return "low";
  const sorted = [...cleanPassTimes].sort((a, b) => a - b);
  const secondFastest = sorted[1]!;
  const tolerance = Math.max(CONFIDENCE_ABSOLUTE_TOLERANCE_SECONDS, CONFIDENCE_RELATIVE_TOLERANCE * modelTime);
  return modelTime - secondFastest > tolerance ? "low" : "high";
}

function lapZoneTrace(lap: KeptLap, projection: LineProjection, profile: SpeedProfile): { frames: ZonePassFrame[]; period: number } {
  const n = lap.packets.length;
  const frames = new Array<ZonePassFrame>(n);
  if (n === 0) return { frames, period: 0 };
  const dt = frameDt(lap.packets);
  let elapsed = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0) elapsed += dt[i - 1]!;
    frames[i] = {
      distance: profile.distance[projection.station[i]!]!,
      elapsed,
      masked: lap.exclude[i] !== 0 || lap.pit[i] !== 0,
    };
  }
  return { frames, period: elapsed + dt[n - 1]! };
}

function cornerConfidences(
  targets: readonly CornerTargets[],
  profile: SpeedProfile,
  kept: readonly KeptLap[],
  projections: readonly LineProjection[],
): CornerConfidence[] {
  const traces = kept.map((lap, index) => lapZoneTrace(lap, projections[index]!, profile));
  return targets.map((target) => {
    const cleanPasses: number[] = [];
    const modelTime = zoneProfileTime(profile, target.brakeAt, target.fullThrottleAt);
    for (const trace of traces) {
      const pass = measureZonePass(trace.frames, profile.length, trace.period, target.brakeAt, target.fullThrottleAt);
      if (pass?.clean && pass.time !== null) cleanPasses.push(pass.time);
    }
    return cornerConfidence(cleanPasses, modelTime);
  });
}

function cornerTargetsFor(targets: readonly CornerTargets[], profile: SpeedProfile, input: RacingLineBuildInput, limits: VehicleLimits, confidence: readonly CornerConfidence[]): CornerTarget[] {
  return targets.map((target, index) => ({
    index: index + 1,
    segmentKey: segmentKeyAt(input.segments, target.apexAt / profile.length),
    brakeAt: round(target.brakeAt, 1),
    apexAt: round(target.apexAt, 1),
    fullThrottleAt: round(target.fullThrottleAt, 1),
    entrySpeed: round(target.entrySpeed, 2),
    apexSpeed: round(target.apexSpeed, 2),
    apexLateral: round(limits.lateral(target.apexSpeed), 2),
    entryBraking: round(limits.braking(target.entrySpeed), 2),
    confidence: confidence[index]!,
  }));
}

/** The envelope exactly as the personal line fits it: off-track and pit frames masked out of every basis lap. */
export function fitBasisEnvelope(input: Pick<RacingLineBuildInput, "gameId" | "telemetry" | "leftEdge" | "rightEdge" | "pitLane">) {
  const prepared = prepareTelemetry(input.telemetry, { leftEdge: input.leftEdge, rightEdge: input.rightEdge, pitLane: input.pitLane });
  return { prepared, fitted: fitGripEnvelope(prepared.inputs, input.gameId) };
}

export function solveRacingLine(input: RacingLineBuildInput): PersonalRacingLine {
  const { prepared, fitted } = fitBasisEnvelope(input);

  const spacing = polylineLength(input.leftEdge) / 3 > LONG_TRACK_STATIONS ? 5 : 3;
  const missing = envelopeInsufficiency(fitted);
  const limits = missing ? null : envelopeLimits(fitted);
  let solved: MinCurvatureLine;
  let profile: SpeedProfile | null = null;
  if (limits) {
    const candidate = pickCandidate(input.leftEdge, input.rightEdge, spacing, limits);
    const refined = refineExitGains(candidate, input.leftEdge, input.rightEdge, spacing, limits);
    solved = refined.line;
    profile = refined.profile;
  } else {
    solved = minimumCurvatureLine(input.leftEdge, input.rightEdge, { spacing, margin: CAR_MARGIN });
  }
  const linePoints = solved.points.map((p) => [p.x, p.z] as const);
  const projections = prepared.kept.map((lap) => projectOntoLine(lap.packets, linePoints));
  const offsets = collectOffsets(prepared.kept, projections);
  if (offsetPercentile(offsets, 0.5) > COORDINATE_MISMATCH_METRES) return { status: "unavailable", reason: "coordinate-mismatch" };

  const envelope = GripEnvelopeSchema.parse(fitted);
  if (missing) return { status: "insufficient-data", reason: missing, envelope };
  if (!limits || !profile) return { status: "insufficient-data", reason: "no-drive", envelope };
  const targets = cornerTargets(profile, limits);
  const phase = linePhases(profile, targets);
  const confidence = cornerConfidences(targets, profile, prepared.kept, projections);
  const corners = cornerTargetsFor(targets, profile, input, limits, confidence);

  return PersonalRacingLineSchema.parse({
    status: "ready",
    line: {
      points: linePoints.map(([x, z]) => [round(x, 2), round(z, 2)]),
      distance: Array.from(profile.distance, (d) => round(d, 1)),
      speed: Array.from(profile.speed, (v) => round(v, 2)),
      phase,
      length: round(profile.length, 1),
    },
    corners,
    envelope,
    generator: {
      limits: envelope.bins.map((bin) => ({
        speed: bin.speed,
        lateral: round(limits.lateral(bin.speed), 2),
        braking: round(limits.braking(bin.speed), 2),
        drive: round(limits.drive(bin.speed), 2),
      })),
      margin: CAR_MARGIN,
      spacing,
      frames: { used: prepared.used, offTrack: prepared.offTrack },
    },
    predictedLapTime: round(profile.lapTime, 3),
    basis: {
      scope: input.basisScope,
      lapIds: input.lapIds,
      lapSetHash: input.lapSetHash,
      algorithmVersion: input.algorithmVersion,
      computedAt: new Date().toISOString(),
    },
  });
}

