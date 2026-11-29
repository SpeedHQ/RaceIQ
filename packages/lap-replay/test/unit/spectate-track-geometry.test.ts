import * as THREE from "three";
import { expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { TrackMapBoundaries } from "../../contracts/host"
import type { SpectatePair } from "../../contracts/spectate"
import { createRibbonPool, updateRibbonPool, disposeRibbonPool, type RibbonRun } from "@raceiq/scene-3d/wireframe/LineResources";
import { loadVenue, type VenueLines } from "@raceiq/scene-3d/rendering/evo-venue-stream";
import { liftTrackLine } from "../../ui/spectate-elevation";
import { center, leftEdge, rightEdge, origin, geometry, expectOnPaths, type Point } from "../support/spectate-track-geometry";

initGameAdapters({ f1Experiments: true, iracingAdapter: true, ams2Adapter: true });


test("track dashes retain 6/1 metre alpha masking across uneven samples, duplicates and corners", () => {
  const runtime = geometry("lmu", center);
  const edge = [{ x: 0, z: 0 }, { x: 2, z: 0 }, { x: 2, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 16 }];
  runtime.setOutline(null, { leftEdge: edge, rightEdge: [], centerLine: [], pitLane: null, coordSystem: "lmu" });
  expect(runtime.edgeRuns).toHaveLength(1);
  expect(runtime.edgeRuns[0]!.map(p => [p.x + origin.x, p.z + origin.z, p.alpha])).toEqual([
    [0, 0, 1], [2, 0, 1], [4, 0, 1], [4, 2, 1], [4, 2, 0],
    [4, 3, 0], [4, 3, 1], [4, 9, 1], [4, 9, 0], [4, 10, 0],
    [4, 10, 1], [4, 16, 1],
  ]);
  const long = geometry("lmu", center);
  long.setOutline(null, {
    leftEdge: Array.from({ length: 5001 }, (_, x) => ({ x, z: 0 })),
    rightEdge: [], centerLine: [], pitLane: null, coordSystem: "lmu",
  });
  // Unit rendering has no DOM to resolve the scene's CSS color tokens.
  for (const run of long.edgeRuns) for (const point of run) point.color = 0xffffff;
  const pool = createRibbonPool();
  updateRibbonPool(pool, new THREE.PerspectiveCamera(), long.edgeRuns, 2, 800);
  expect(long.edgeRuns).toHaveLength(1);
  expect(pool.slots).toHaveLength(1);
  disposeRibbonPool(pool);
});
test("ribbon alpha breaks share identical corner cross-sections without connector geometry", () => {
  const pool = createRibbonPool();
  const color = new THREE.Color("white");
  const run: RibbonRun = [
    { x: 0, y: 0, z: -10, color, alpha: 1 },
    { x: 1, y: 0, z: -10, color, alpha: 1 },
    { x: 1, y: 0, z: -10, color, alpha: 0 },
    { x: 2, y: 1, z: -10, color, alpha: 0 },
  ];
  updateRibbonPool(pool, new THREE.PerspectiveCamera(), [run], 4, 800);
  expect(pool.material.vertexColors).toBe(true);
  expect(pool.material.transparent).toBe(true);
  const slot = pool.slots[0]!;
  expect(Array.from(slot.positions.slice(6, 12))).toEqual(Array.from(slot.positions.slice(12, 18)));
  expect(slot.colors[11]).toBe(1);
  expect(slot.colors[15]).toBe(1);
  expect(slot.colors[19]).toBe(0);
  expect(slot.colors[23]).toBe(0);
  disposeRibbonPool(pool);
});

test("near-plane crossings retain CPU clipping and use visible-span meshes", () => {
  const pool = createRibbonPool();
  const color = new THREE.Color("white");
  const run: RibbonRun = [
    { x: 0, y: 0, z: -1, color },
    { x: 1, y: 0, z: 1, color },
    { x: 2, y: 0, z: -1, color },
  ];
  updateRibbonPool(pool, new THREE.PerspectiveCamera(), [run], 4, 800);
  expect(pool.slots).toHaveLength(2);
  expect(pool.slots.every((slot) => slot.mesh.visible)).toBe(true);
  disposeRibbonPool(pool);
});

const cases = [
  ["fm-2023", "forza", false],
  ["f1-2025", "f1-2025", false],
  ["acc", "acc", false],
  ["ac-evo", "acc", false],
  ["lmu", "lmu", false],
  ["ams2", "ams2-world", false],
] as const;

for (const [gameId, coordSystem, flip] of cases) {
  for (const partial of [false, true]) {
    test(`${gameId} preserves world boundaries for ${partial ? "partial" : "off-center"} laps`, () => {
      // A tighter, shifted racing line must never shrink or reposition the circuit.
      const driven = center.map(p => ({ x: (flip ? -p.x : p.x) * 0.9 + 3, z: p.z * 0.9 }));
      const runtime = geometry(gameId, partial ? driven.slice(0, 2) : driven);
      const boundaries: TrackMapBoundaries = {
        leftEdge, rightEdge, centerLine: partial ? [] : center,
        pitLane: null, raceLine: null, coordSystem,
        additionalSections: [{ leftEdge: leftEdge.slice(0, 3), rightEdge: rightEdge.slice(0, 3) }],
      };
      runtime.setOutline(null, boundaries);
      const expected = (points: Point[]) => points.map(p => ({ x: (flip ? -p.x : p.x) - origin.x, z: p.z - origin.z }));
      expectOnPaths(runtime.edgeRuns, [
        expected(leftEdge), expected(rightEdge), expected(leftEdge.slice(0, 3)), expected(rightEdge.slice(0, 3)),
      ]);
      expect(runtime.lineRuns[0][0][0]).toMatchObject({ x: driven[0].x - origin.x, z: driven[0].z - origin.z });
    });
  }
}



test("a partial ACC lap cannot mirror or resize the loaded fallback outline", () => {
  const runtime = geometry("acc", center.slice(0, 2));
  runtime.setOutline(center, null);
  expect(runtime.edgeRuns).toHaveLength(1);
  expectOnPaths(runtime.edgeRuns, [center.map(p => ({ x: p.x - origin.x, z: p.z - origin.z }))]);
});

test("fallback outline stays solid while recorded car lines retain true run gaps", () => {
  const runtime = geometry("lmu", center);
  const pair = Reflect.get(runtime, "pair") as SpectatePair;
  const samples = pair.a.samples.map((sample, i) => ({
    ...sample,
    time: i === 2 ? 1 : i * 0.05,
    run: i < 2 ? 0 : 1,
  }));
  Object.assign(pair.a, { samples });
  runtime.setOutline(center, null);
  expect(runtime.edgeRuns).toHaveLength(1);
  expect(runtime.edgeRuns[0]!.every(point => point.alpha === 1)).toBe(true);
  expect(runtime.lineRuns[0]).toHaveLength(2);
});
test("unregistered geometry retains validated coordinate fitting", () => {
  const runtime = geometry("fm-2023", center.map(p => ({ x: p.x + 3, z: p.z })));
  const raw = (points: Point[]) => points.map(p => ({ x: p.x * 10, z: p.z * 10 }));
  runtime.setOutline(null, { leftEdge: raw(leftEdge), rightEdge: raw(rightEdge), centerLine: raw(center), pitLane: null, raceLine: null, coordSystem: "tumftm" });
  expect(runtime.edgeRuns[0][0].x).toBeCloseTo(leftEdge[0].x + 3 - origin.x, 6);
  expect(runtime.edgeRuns[0][0].z).toBeCloseTo(leftEdge[0].z - origin.z, 6);
});

test("both F1 track edges follow the recorded lap uphill instead of passing beneath asphalt", () => {
  const runtime = geometry("f1-2025", [0, 5, 10].map(z => ({ x: 0, z })));
  const { a, b } = Reflect.get(runtime, "pair") as SpectatePair;
  const samples = a.samples.map((s, i) => ({ ...s, values: { ...s.values, "motion.position-y": 100 + i } }));
  for (const lap of [a, b]) Object.assign(lap, { samples });
  const edge = (x: number) => [0, 5, 10].map(z => ({ x, z }));
  runtime.setOutline(null, { coordSystem: "f1-2025", leftEdge: edge(-4), rightEdge: edge(4), centerLine: edge(0), pitLane: null });
  expect(runtime.edgeRuns).toHaveLength(2);
  for (const run of runtime.edgeRuns) {
    expect(run[0]!.y + origin.y).toBe(100);
    expect(run.at(-1)!.y + origin.y).toBe(102);
  }
});

test("schematic F1 geometry interpolates held moving packets without freezing badges", () => {
  const positions = [0, 2, 2, 6, 8];
  const runtime = geometry("f1-2025", positions.map(z => ({ x: 0, z })));
  const pair = Reflect.get(runtime, "pair") as SpectatePair;
  const samples = pair.a.samples.map((sample, i) => ({
    ...sample, time: i * 0.02, distance: i * 2,
    values: { ...sample.values, "motion.yaw": 0, "motion.speed": 100 },
  }));
  for (const lap of [pair.a, pair.b]) Object.assign(lap, { samples, motionSamples: samples.filter((_, i) => i !== 2) });
  runtime.setOutline(null, {
    coordSystem: "f1-2025", centerLine: [0, 2, 4, 6, 8].map(z => ({ x: 0, z })),
    leftEdge: [{ x: -5, z: 0 }, { x: -5, z: 8 }], rightEdge: [{ x: 5, z: 0 }, { x: 5, z: 8 }],
    pitLane: null,
  });
  const sources = Reflect.get(runtime, "projectedLaneSources") as { z: number }[][][];
  expect(sources[0][0].map(p => p.z + origin.z)).toEqual([0, 2, 4, 6, 8]);
  expect(runtime.lineRuns[0][0].map(p => p.z + origin.z)).toEqual(positions);
});

test("EVO replay matches authored XYZ without mirroring native or calibrated track geometry", () => {
  const runtime = geometry("ac-evo", [12, 16, 20].map(x => ({ x, z: 23 })));
  const pair = Reflect.get(runtime, "pair") as SpectatePair;
  const canvas = Reflect.get(runtime, "canvas") as HTMLCanvasElement;
  const root = Reflect.get(runtime, "evoSceneRoot") as THREE.Group;
  const setVenueLines = (lines: VenueLines | null) => Reflect.get(runtime, "setVenueLines").call(runtime, lines);
  const standard = [12, 16, 20].map(x => ({ x, z: 21 }));
  const samples = pair.a.samples.map((sample, index) => ({
    ...sample, values: { ...sample.values, "motion.position-y": [7, undefined, 13][index] },
  }));
  for (const lap of [pair.a, pair.b]) Object.assign(lap, { samples });
  runtime.setOutline(null, {
    coordSystem: "acc", leftEdge: standard, rightEdge: standard.map(({ x, z }) => ({ x, z: z + 4 })),
    centerLine: standard.map(({ x, z }) => ({ x, z: z + 2 })), raceLine: standard, pitLane: null,
  });
  const fallbackRuns = runtime.edgeRuns.map(run => [...run]);
  const fallbackDots = [...Reflect.get(runtime, "racingLinePositions")];
  const calibratedDots = runtime.racingLinePoints;
  expect(calibratedDots.parent).toBe(runtime.overlayWindow);
  expect(canvas.dataset.trackGeometrySource).toBe("calibrated-boundaries");
  expect(canvas.dataset.trackEdgeWorldYRange).toBe("7,13");
  expect(runtime.lineRuns[0]![0]!.map(({ y }) => y + origin.y)).toEqual([7, 10, 13]);
  const authored = [{ x: 12, y: 60, z: 21 }, { x: 18, y: 68, z: 21 }];
  root.visible = true;
  setVenueLines({ leftEdge: authored, raceLine: authored, centerLine: authored });
  expect(canvas.dataset.trackGeometrySource).toBe("native-venue");
  expect(canvas.dataset.trackEdgeWorldYRange).toBe("7,68");
  expect(calibratedDots.parent).toBeNull();
  expect(runtime.racingLinePoints.parent).toBe(runtime.overlayWindow);
  const firstDash = runtime.edgeRuns[0]!;
  expect(firstDash[0]).toMatchObject({ x: 12 - origin.x, y: 60 - origin.y, z: 21 - origin.z, alpha: 1 });
  expect(firstDash[1]!.x + origin.x).toBeCloseTo(15.6);
  expect(firstDash[1]!.y + origin.y).toBeCloseTo(64.8);
  expect(firstDash[2]).toMatchObject({ x: firstDash[1]!.x, y: firstDash[1]!.y, z: firstDash[1]!.z, alpha: 0 });
  expect(runtime.edgeRuns[1]).toEqual(fallbackRuns[1]!);
  const dots = Reflect.get(runtime, "racingLinePositions") as number[];
  expect(dots[3]! + origin.x).toBeCloseTo(13.8);
  expect(dots[4]! + origin.y).toBeCloseTo(62.4);
  expect(dots[5]! + origin.z).toBe(21);
  const schematic = Reflect.get(runtime, "centerLineRuns") as RibbonRun[];
  expect(schematic[0]!.every(point => point.y + origin.y === 0)).toBe(true);

  Reflect.get(runtime, "selectTrackGeometry").call(runtime, false);
  expect(runtime.edgeRuns).toEqual(fallbackRuns);
  Reflect.get(runtime, "selectTrackGeometry").call(runtime, true);
  expect(canvas.dataset.trackGeometrySource).toBe("native-venue");
  root.visible = false;
  setVenueLines(null);
  expect(canvas.dataset.trackGeometrySource).toBe("calibrated-boundaries");
  expect(runtime.edgeRuns).toEqual(fallbackRuns);
  expect(Reflect.get(runtime, "racingLinePositions")).toEqual(fallbackDots);
});

test("XZ-only geometry extends and interpolates trusted elevations without dropping to world zero", () => {
  const points = [0, 10, 20, 30, 50].map(x => ({ x, z: 2 }));
  const elevated = liftTrackLine(points, x => x === 10 ? 30 : x === 30 ? 36 : undefined, 0);
  expect(elevated.map(({ y }) => y)).toEqual([30, 30, 33, 36, 36]);
});

test("venue manifests accept partial native lines but reject geometry without finite XYZ", async () => {
  const venue = { cellSize: 64, cells: ["base"], meshCount: 1, roadBounds: [-5, 2, 0, 5, 8, 10] };
  const load = (lines?: unknown) => loadVenue("/api/replay/evo-scene/venue", new AbortController().signal, async () => Response.json({ ...venue, lines }));
  await expect(load()).resolves.toMatchObject(venue);
  const lines = { rightEdge: [{ x: 2, y: 3, z: 4 }, { x: 3, y: 5, z: 6 }] };
  await expect(load(lines)).resolves.toMatchObject({ lines });
  await expect(load({ rightEdge: [{ x: 2, z: 4 }] })).rejects.toThrow("Invalid venue manifest");
  await expect(load({ additionalSections: [{ leftEdge: [], rightEdge: [{ x: 2, y: null, z: 4 }] }] })).rejects.toThrow("Invalid venue manifest");
});
