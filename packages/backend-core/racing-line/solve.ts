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
import { offsetPercentile, projectOntoLine } from "./compare";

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

function collectOffsets(kept: readonly KeptLap[], linePoints: readonly (readonly [number, number])[]) {
  const offsets: number[] = [];
  for (const lap of kept) {
    const projection = projectOntoLine(lap.packets, linePoints);
    for (let i = 0; i < projection.offset.length; i++) {
      if (!lap.pit[i] && Number.isFinite(projection.offset[i])) offsets.push(projection.offset[i]);
    }
  }
  return offsets;
}

function cornerTargetsFor(targets: ReturnType<typeof cornerTargets>, profile: ReturnType<typeof speedProfile>, input: RacingLineBuildInput, limits: Parameters<typeof cornerTargets>[1]): CornerTarget[] {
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
  }));
}

export function solveRacingLine(input: RacingLineBuildInput): PersonalRacingLine {
  const corridor = { leftEdge: input.leftEdge, rightEdge: input.rightEdge, pitLane: input.pitLane };
  const prepared = prepareTelemetry(input.telemetry, corridor);

  const spacing = polylineLength(input.leftEdge) / 3 > LONG_TRACK_STATIONS ? 5 : 3;
  const fitted = fitGripEnvelope(prepared.inputs, input.gameId);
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
  const offsets = collectOffsets(prepared.kept, linePoints);
  if (offsetPercentile(offsets, 0.5) > COORDINATE_MISMATCH_METRES) return { status: "unavailable", reason: "coordinate-mismatch" };

  const envelope = GripEnvelopeSchema.parse(fitted);
  if (missing) return { status: "insufficient-data", reason: missing, envelope };
  if (!limits || !profile) return { status: "insufficient-data", reason: "no-drive", envelope };
  const targets = cornerTargets(profile, limits);
  const phase = linePhases(profile, targets);
  const corners = cornerTargetsFor(targets, profile, input, limits);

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

