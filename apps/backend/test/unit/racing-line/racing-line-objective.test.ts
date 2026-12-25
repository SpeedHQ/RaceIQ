import { beforeAll, describe, expect, test } from "bun:test";
import { envelopeLimits } from "@raceiq/analysis-core/racing/analysis/laps/grip-envelope";
import { NO_STRAIGHT_PENALTY, PERSONAL_LINE_APPROACH, PERSONAL_LINE_CANDIDATES, RACING_LINE_APPROACHES } from "@raceiq/backend-core/racing-line/approaches";
import { solveRacingLine, type RacingLineBuildInput } from "@raceiq/backend-core/racing-line/solve";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { minimumCurvatureLine, speedProfile, type VehicleLimits } from "@raceiq/shared/racing/tracks/racing-line";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { initServerGameAdapters } from "../../../src/games/init";
import { decodeRacingLineFixture, type DecodedFixture } from "../../support/racing-line-captures";

initGameAdapters();
initServerGameAdapters();

type ReadyLine = Extract<PersonalRacingLine, { status: "ready" }>;

const LOW_POWER_LIMITS: VehicleLimits = {
  lateral: () => 6,
  braking: () => 3,
  drive: (speed) => Math.min(1.5, 80 / Math.max(speed, 1)),
  topSpeed: 70,
};

const HIGH_POWER_LIMITS: VehicleLimits = {
  lateral: () => 20,
  braking: () => 18,
  drive: (speed) => Math.min(12, 500 / Math.max(speed, 1)),
  topSpeed: 90,
};

function ellipseCorridor(count: number, rx: number, rz: number, halfWidth: number, phase: number) {
  const center: Point[] = [];
  for (let i = 0; i < count; i++) {
    const theta = phase + (2 * Math.PI * i) / count;
    center.push({ x: rx * Math.cos(theta), z: rz * Math.sin(theta) });
  }
  const leftEdge: Point[] = [];
  const rightEdge: Point[] = [];
  for (let i = 0; i < count; i++) {
    const prev = center[(i - 1 + count) % count]!;
    const next = center[(i + 1) % count]!;
    const point = center[i]!;
    const tx = next.x - prev.x, tz = next.z - prev.z;
    const length = Math.hypot(tx, tz);
    const nx = -tz / length, nz = tx / length;
    leftEdge.push({ x: point.x + nx * halfWidth, z: point.z + nz * halfWidth });
    rightEdge.push({ x: point.x - nx * halfWidth, z: point.z - nz * halfWidth });
  }
  return { leftEdge, rightEdge };
}

function maxPointDistance(a: readonly Point[], b: readonly Point[]): number {
  let max = 0;
  for (let i = 0; i < a.length; i++) max = Math.max(max, Math.hypot(a[i]!.x - b[i]!.x, a[i]!.z - b[i]!.z));
  return max;
}

const OVAL = ellipseCorridor(180, 240, 110, 8, 0);
const WRAP_OVAL = ellipseCorridor(180, 240, 110, 8, 0.5);
const SYNTHETIC_OPTIONS = { spacing: 8, margin: 1.2, iterations: 2, straightPenalty: NO_STRAIGHT_PENALTY } as const;

function fixtureInput(fixture: DecodedFixture): RacingLineBuildInput {
  const boundary = getServerGame(fixture.gameId).trackGeometry!.boundaries(fixture.trackId)!;
  const laps = fixture.laps.filter((lap) => (lap.isValid || lap.invalidReason === "track limits") && lap.telemetry.length >= 30);
  return {
    gameId: fixture.gameId,
    lapIds: laps.map((lap) => lap.id),
    lapSetHash: "objective-fixture",
    basisScope: "car",
    algorithmVersion: 1,
    telemetry: laps.map((lap) => lap.telemetry),
    leftEdge: boundary.leftEdge,
    rightEdge: boundary.rightEdge,
    pitLane: boundary.pitLane,
    segments: [],
  };
}

describe("personal racing line objective", () => {
  let fixture: DecodedFixture;
  let input: RacingLineBuildInput;
  let ready: ReadyLine;
  let limits: VehicleLimits;

  beforeAll(async () => {
    fixture = await decodeRacingLineFixture("ac-evo");
    input = fixtureInput(fixture);
    const solved = solveRacingLine(input);
    if (solved.status !== "ready") throw new Error(`expected ready, got ${solved.status}`);
    ready = solved;
    limits = envelopeLimits(solved.envelope)!;
  }, 120_000);

  test("candidates are the three agreed presets without changing the approach table", () => {
    expect(RACING_LINE_APPROACHES.map((approach) => approach.name)).toEqual([
      "Pure min curvature",
      "Track-map default",
      "Default + trims",
      "Exit weighting 0.5",
      "Best score combo",
      "Spare-grip length",
      "Shortest-path blend",
      "Speed² weighting",
    ]);
    expect(PERSONAL_LINE_CANDIDATES.map((approach) => approach.name)).toEqual([
      "Track-map default",
      "Exit weighting 0.5",
      "Spare-grip length",
    ]);
    expect(PERSONAL_LINE_CANDIDATES[1]).toBe(PERSONAL_LINE_APPROACH);
    expect(RACING_LINE_APPROACHES[1]).toBe(PERSONAL_LINE_CANDIDATES[0]);
    expect(RACING_LINE_APPROACHES[5]).toBe(PERSONAL_LINE_CANDIDATES[2]);
    expect(RACING_LINE_APPROACHES.indexOf(PERSONAL_LINE_APPROACH)).toBe(3);
  });

  test("solved personal line predicts no slower than the track-map default line", () => {
    const boundary = getServerGame(fixture.gameId).trackGeometry!.boundaries(fixture.trackId)!;
    const defaultLine = minimumCurvatureLine(boundary.leftEdge, boundary.rightEdge, {
      spacing: ready.generator.spacing,
      margin: ready.generator.margin,
    });
    const defaultLapTime = speedProfile(defaultLine.points, limits).lapTime;
    expect(ready.predictedLapTime).toBeLessThanOrEqual(Math.round(defaultLapTime * 1000) / 1000);
  });

  test("different vehicle limits produce different lines on the same corridor", () => {
    const low = minimumCurvatureLine(OVAL.leftEdge, OVAL.rightEdge, {
      ...SYNTHETIC_OPTIONS,
      costs: { limits: LOW_POWER_LIMITS, lengthWeight: 0.0008, lengthWhereGripSpare: true, speedExponent: 2, exitGain: 1 },
    });
    const high = minimumCurvatureLine(OVAL.leftEdge, OVAL.rightEdge, {
      ...SYNTHETIC_OPTIONS,
      costs: { limits: HIGH_POWER_LIMITS, lengthWeight: 0.0008, lengthWhereGripSpare: true, speedExponent: 2, exitGain: 1 },
    });
    expect(low.points).toHaveLength(high.points.length);
    expect(maxPointDistance(low.points, high.points)).toBeGreaterThan(1e-3);
  });

  test("constant exitGainAt gives the same line as exitGain", () => {
    const global = minimumCurvatureLine(OVAL.leftEdge, OVAL.rightEdge, {
      ...SYNTHETIC_OPTIONS,
      costs: { limits: HIGH_POWER_LIMITS, exitGain: 0.75 },
    });
    const positional = minimumCurvatureLine(OVAL.leftEdge, OVAL.rightEdge, {
      ...SYNTHETIC_OPTIONS,
      costs: { limits: HIGH_POWER_LIMITS, exitGainAt: () => 0.75 },
    });
    expect(positional.points).toHaveLength(global.points.length);
    expect(maxPointDistance(positional.points, global.points)).toBeLessThan(1e-9);
  });

  test("omitting costs and passing exitGain 0 give the same line", () => {
    const omitted = minimumCurvatureLine(OVAL.leftEdge, OVAL.rightEdge, SYNTHETIC_OPTIONS);
    const zero = minimumCurvatureLine(OVAL.leftEdge, OVAL.rightEdge, {
      ...SYNTHETIC_OPTIONS,
      costs: { limits: HIGH_POWER_LIMITS, exitGain: 0 },
    });
    expect(zero.points).toHaveLength(omitted.points.length);
    expect(maxPointDistance(zero.points, omitted.points)).toBeLessThan(1e-9);
  });

  test("an exit gain zone wrapping the start/finish affects stations on both sides", () => {
    const zero = minimumCurvatureLine(WRAP_OVAL.leftEdge, WRAP_OVAL.rightEdge, {
      ...SYNTHETIC_OPTIONS,
      costs: { limits: HIGH_POWER_LIMITS, exitGain: 0 },
    });
    const wrapped = minimumCurvatureLine(WRAP_OVAL.leftEdge, WRAP_OVAL.rightEdge, {
      ...SYNTHETIC_OPTIONS,
      costs: {
        limits: HIGH_POWER_LIMITS,
        exitGainAt: (fraction: number) => (fraction >= 0.85 || fraction <= 0.15 ? 2 : 0),
      },
    });
    expect(wrapped.points).toHaveLength(zero.points.length);
    let afterStart = 0;
    let beforeStart = 0;
    const edge = Math.max(1, Math.floor(zero.points.length * 0.12));
    for (let i = 0; i < zero.points.length; i++) {
      const distance = Math.hypot(wrapped.points[i]!.x - zero.points[i]!.x, wrapped.points[i]!.z - zero.points[i]!.z);
      if (i < edge) afterStart = Math.max(afterStart, distance);
      if (i >= zero.points.length - edge) beforeStart = Math.max(beforeStart, distance);
    }
    expect(afterStart).toBeGreaterThan(1e-4);
    expect(beforeStart).toBeGreaterThan(1e-4);
  });

  test("solving twice with the same input gives identical points", () => {
    const second = solveRacingLine(input);
    if (second.status !== "ready") throw new Error(`expected ready, got ${second.status}`);
    expect(second.line.points).toEqual(ready.line.points);
    expect(second.predictedLapTime).toBe(ready.predictedLapTime);
  }, 120_000);
});
