import { frameDt } from "@raceiq/analysis-core/racing/analysis/laps/frame-time";
import { envelopeInsufficiency, envelopeLimits, fitGripEnvelope, type GripLapInput } from "@raceiq/analysis-core/racing/analysis/laps/grip-envelope";
import { fittingMask, wheelsOutside } from "@raceiq/analysis-core/racing/analysis/laps/track-excursions";
import type { GameId } from "@raceiq/shared/games/ids";
import { cornerKey } from "@raceiq/shared/racing/tracks/keys";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { cornerTargets, linePhases, minimumCurvatureLine, speedProfile } from "@raceiq/shared/racing/tracks/racing-line";
import {
  GripEnvelopeSchema,
  PersonalRacingLineSchema,
  type CornerTarget,
  type PersonalRacingLine,
} from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { PERSONAL_LINE_APPROACH } from "./approaches";
import { offsetPercentile, projectOntoLine } from "./compare";

export interface RacingLineBuildInput {
  gameId: GameId;
  lapIds: number[];
  lapSetHash: string;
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
  const solved = minimumCurvatureLine(input.leftEdge, input.rightEdge, {
    spacing,
    margin: CAR_MARGIN,
    ...(limits ? PERSONAL_LINE_APPROACH.options(limits) : {}),
  });
  const linePoints = solved.points.map((p) => [p.x, p.z] as const);
  const offsets = collectOffsets(prepared.kept, linePoints);
  if (offsetPercentile(offsets, 0.5) > COORDINATE_MISMATCH_METRES) return { status: "unavailable", reason: "coordinate-mismatch" };

  const envelope = GripEnvelopeSchema.parse(fitted);
  if (missing) return { status: "insufficient-data", reason: missing, envelope };
  if (!limits) return { status: "insufficient-data", reason: "no-drive", envelope };

  const profile = speedProfile(solved.points, limits);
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
      lapIds: input.lapIds,
      lapSetHash: input.lapSetHash,
      algorithmVersion: input.algorithmVersion,
      computedAt: new Date().toISOString(),
    },
  });
}

