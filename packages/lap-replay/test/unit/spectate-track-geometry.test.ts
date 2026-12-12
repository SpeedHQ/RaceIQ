import * as THREE from "three";
import { expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { TrackMapBoundaries } from "../../contracts/host"
import type { SpectatePair, SpectateReading } from "../../contracts/spectate";
import { createRibbonPool, updateRibbonPool, disposeRibbonPool, type RibbonRun } from "@raceiq/scene-3d/wireframe/LineResources";
import { loadVenue, type VenueLines } from "@raceiq/scene-3d/rendering/venue-stream";
import { liftTrackLine } from "../../ui/spectate-elevation";
import { center, leftEdge, rightEdge, origin, geometry, expectOnPaths, type GeometryProbe, type Point } from "../support/spectate-track-geometry";
import { createSpectateController } from "../../ui/spectate-replay";
import { createInputWall, disposeInputWall } from "../../ui/input-wall";

initGameAdapters();

test("iRacing map elevations come only from fixed reference vertices", () => {
  const runtime = geometry("iracing", center);
  const probe = runtime as unknown as { pair: { a: { samples: { scenePose?: unknown }[] } } };
  for (let i = 0; i < center.length; i++) {
    const point = center[i]!;
    probe.pair.a.samples[i]!.scenePose = { ...point, y: 500 + i * 100, yaw: 0, source: "measured" };
  }
  runtime.setOutline(null, {
    leftEdge: center, rightEdge: center, centerLine: center, pitLane: null, coordSystem: "iracing-replay",
    vertexHeightsM: center.map((_, index) => index + 2),
  });
  expect(runtime.edgeRuns.length).toBe(2);
  const worldHeights = runtime.edgeRuns.flatMap((run) => run.map((point) => Number((point.y + origin.y).toFixed(5))));
  expect(new Set(worldHeights).size).toBeGreaterThan(1);
  expect(worldHeights.every((height) => height >= 2 && height <= center.length + 1)).toBe(true);
});

test("iRacing retains approximate map bounds without replacing the recorded route", () => {
  const runtime = geometry("iracing", center);
  const schematic = center.map((p, i) => ({ x: p.x, z: p.z + (i === 4 ? 18 : 0) }));
  runtime.setOutline(schematic, {
    leftEdge: schematic.map(p => ({ x: p.x - 2, z: p.z })),
    rightEdge: schematic.map(p => ({ x: p.x + 2, z: p.z })),
    centerLine: schematic, pitLane: null, coordSystem: "iracing-map",
  });
  expect(runtime.edgeRuns).toHaveLength(2);
  // The fixture exposes the same canvas diagnostics as the live renderer.
  const probe = runtime as unknown as { canvas: { dataset: Record<string, string> } };
  expect(probe.canvas.dataset.trackGeometrySource).toBe("calibrated-boundaries");
  expect(runtime.lineRuns[0][0]![0]!.x + origin.x).toBeCloseTo(center[0]!.x);
});

function drawGeometry(runtime: GeometryProbe, a: SpectateReading | null, b: SpectateReading | null, radius: number) {
  const camera = new THREE.PerspectiveCamera();
  const target = new THREE.Vector3();
  camera.position.set(0, radius, 0);
  camera.lookAt(target);
  const snapshot = { a, b, time: a?.time ?? 0, playing: false, seeking: false };
  runtime.overlayWindow.clippingPlanes = [
    new THREE.Plane(new THREE.Vector3(1, 0, 0)), new THREE.Plane(new THREE.Vector3(-1, 0, 0)),
    new THREE.Plane(new THREE.Vector3(0, 0, 1)), new THREE.Plane(new THREE.Vector3(0, 0, -1)),
  ];
  const groups = [new THREE.Group(), new THREE.Group()];
  Object.assign(runtime, {
    camera, controls: { target, update: () => {} }, groups, markers: [new THREE.Sprite(), new THREE.Sprite()],
    slots: [{ springs: [], wheels: [], groundLift: 0, contactDrop: 0.42 }, { springs: [], wheels: [], groundLift: 0, contactDrop: 0.42 }],
    heaveScratch: [[0, 0, 0, 0], [0, 0, 0, 0]], suspensions: [null, null],
    attitudeScratch: [0, 1].map(() => ({ roadPitch: 0, roadRoll: 0, chassis: { pitch: 0, roll: 0 } })),
    modelLengths: [4, 4], initialized: true, interactionPending: true, settleFrames: 0, dirty: true, fpsCap: 30,
    controller: { getSnapshot: () => snapshot, getFrameSnapshot: () => snapshot },
    renderer: { render: () => {} }, trails: [null, null], fullTrails: [null, null], pendingFrames: [],
    edgePool: createRibbonPool(), gatePool: createRibbonPool(), gateRuns: [], centerLinePool: createRibbonPool(),
    linePools: [createRibbonPool(), createRibbonPool()], schematicLinePools: [createRibbonPool(), createRibbonPool()], inputWalls: [createInputWall(), createInputWall()],
    targetScratch: new THREE.Vector3(), positionScratch: new THREE.Vector3(), deltaScratch: new THREE.Vector3(),
    separationScratch: new THREE.Vector3(), quaternionScratch: new THREE.Quaternion(), sphericalScratch: new THREE.Spherical(),
    zoomIndicator: () => {}, ready: () => {}, error: (message: string) => { throw new Error(message); },
  });
  Reflect.get(runtime, "canvas").clientHeight = 800;
  Reflect.get(runtime, "draw").call(runtime, 1000);
  for (const key of ["edgePool", "centerLinePool", "linePools", "schematicLinePools"]) {
    const value = Reflect.get(runtime, key);
    for (const pool of Array.isArray(value) ? value : [value]) disposeRibbonPool(pool);
  }
  for (const wall of Reflect.get(runtime, "inputWalls")) disposeInputWall(wall);
  return target;
}

test("track overlays without a calibrated centerline clip only at close zoom", () => {
  const runtime = geometry("lmu", [{ x: 10, z: 20 }, { x: 210, z: 20 }]);
  runtime.setOutline([{ x: 10, z: 20 }, { x: 210, z: 20 }], null);
  const reading = { time: 0, distance: 0, pose: { x: 10, y: 4, z: 20, yaw: 0 }, values: {} };
  drawGeometry(runtime, reading, null, 10);
  expect(runtime.focusLaneAvailable).toBe(false);
  expect(runtime.overlayWindow.enabled).toBe(true);
  expect(runtime.overlayWindow.clippingPlanes[1]!.distanceToPoint(new THREE.Vector3(200, 0, 0))).toBeLessThan(0);

  drawGeometry(runtime, reading, null, 400);
  expect(runtime.overlayWindow.enabled).toBe(false);
  expect(runtime.edgeRuns[0]!.at(-1)!.x).toBe(200);
});

for (const gameId of ["ac-evo", "f1-2025", "acc"] as const) {
  test(`${gameId} car and camera follow the resolved replay path and preserve recorded zero`, () => {
    const runtime = geometry(gameId, [0, 4, 8, 12].map(z => ({ x: 0, z })));
    const { a } = Reflect.get(runtime, "pair") as SpectatePair;
    Reflect.get(runtime, "pair").b = null;
    const samples = a.samples.map((sample, i) => ({
      ...sample, values: { ...sample.values, "motion.yaw": 0, "motion.position-y": [100, undefined, 104, 0][i] },
    }));
    Object.assign(a, { samples, duration: samples.at(-1)!.time, motionSamples: gameId === "f1-2025" ? samples : undefined, replay: { envelopes: [] } });
    runtime.setOutline(null);
    expect(runtime.lineRuns[0][0]!.map(({ y }) => y + origin.y)).toEqual([100, 102, 104, 0]);
    const controller = createSpectateController(a, null);
    try {
      for (const [time, y] of [[0.025, 101], [0.05, 102], [samples.at(-1)!.time, 0]]) {
        const reading = controller.sample(time).a;
        const target = drawGeometry(runtime, reading, null, 10);
        expect(target.y + origin.y).toBe(y);
        expect(Reflect.get(runtime, "canvas").dataset.aRenderedCarWorldY).toBe(String(y));
      }
    } finally { controller.dispose(); }
  });

  test(`${gameId} opponent car, camera and path sit at the game's opponent altitude`, () => {
    const runtime = geometry(gameId, [0, 4, 8].map(z => ({ x: 0, z })));
    const { a, b } = Reflect.get(runtime, "pair") as SpectatePair;
    const samples = b.samples.map(sample => ({
      ...sample, values: { ...sample.values, "motion.yaw": 0, "motion.position-y": 123 },
    }));
    Object.assign(a, { duration: 0.1, replay: { envelopes: [] } });
    Object.assign(b, { samples, duration: 0.1, replay: { opponentLapId: "test", envelopes: [] } });
    runtime.setOutline(null);
    const controller = createSpectateController(a, b);
    try {
      // AC EVO opponents carry their own height; other opponents sit on the recorded lap's track (4 m).
      const expectedY = gameId === "ac-evo" ? 123 : 4;
      const reading = controller.sample(0.05).b;
      expect(reading?.pose?.y).toBe(123);
      const target = drawGeometry(runtime, null, reading, 10);
      expect(target.y + origin.y).toBe(expectedY);
      expect(runtime.lineRuns[1][0]![1]!.y + origin.y).toBe(expectedY);
      expect(Reflect.get(runtime, "canvas").dataset.bRenderedCarWorldY).toBe(String(expectedY));
    } finally { controller.dispose(); }
  });
}

test("F1 interpolates car elevation through held motion packets but preserves an exact frame's altitude", () => {
  const runtime = geometry("f1-2025", [0, 0, 8].map(z => ({ x: 0, z })));
  const { a } = Reflect.get(runtime, "pair") as SpectatePair;
  Reflect.get(runtime, "pair").b = null;
  const envelopes = a.samples.map((_, i) => ({ sequence: i }));
  const samples = a.samples.map((sample, i) => ({
    ...sample, frame: envelopes[i], values: { ...sample.values, "motion.yaw": 0, "motion.position-y": i === 2 ? 108 : 100 },
  }));
  Object.assign(a, { samples, duration: 0.1, motionSamples: [samples[0], samples[2]], replay: { envelopes } });
  runtime.setOutline(null);
  const controller = createSpectateController(a, null);
  try {
    const interpolatedTarget = drawGeometry(runtime, controller.sample(0.05).a, null, 10);
    expect(interpolatedTarget.y + origin.y).toBe(104);
    controller.seekFrame("a", 1);
    const exactTarget = drawGeometry(runtime, controller.getSnapshot().a, null, 10);
    expect(exactTarget.y + origin.y).toBe(100);
  } finally { controller.dispose(); }
});


test("track dashes retain 6/1 metre alpha masking across uneven samples, duplicates and corners", () => {
  const runtime = geometry("lmu", center);
  const edge = [{ x: 0, z: 0 }, { x: 2, z: 0 }, { x: 2, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 16 }];
  runtime.setOutline(null, { leftEdge: edge, rightEdge: [], centerLine: [], pitLane: null, coordSystem: "lmu-world" });
  expect(runtime.edgeRuns).toHaveLength(1);
  expect(runtime.edgeRuns[0]!.map(p => [p.x + origin.x, p.z + origin.z, p.alpha])).toEqual([
    [0, 0, 1], [2, 0, 1], [4, 0, 1], [4, 2, 1], [4, 2, 0],
    [4, 3, 0], [4, 3, 1], [4, 9, 1], [4, 9, 0], [4, 10, 0],
    [4, 10, 1], [4, 16, 1],
  ]);
  const long = geometry("lmu", center);
  long.setOutline(null, {
    leftEdge: Array.from({ length: 5001 }, (_, x) => ({ x, z: 0 })),
    rightEdge: [], centerLine: [], pitLane: null, coordSystem: "lmu-world",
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
  ["ac-evo", "ac-evo", false],
  ["lmu", "lmu-world", false],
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
  runtime.setOutline(null, { leftEdge: raw(leftEdge), rightEdge: raw(rightEdge), centerLine: raw(center), pitLane: null, raceLine: null, coordSystem: "unregistered" });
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
