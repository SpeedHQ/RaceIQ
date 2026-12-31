import { afterEach, beforeEach, expect, test } from "bun:test";
import { iracingAdapter } from "@raceiq/game-iracing-metadata/index";
import { registerGame } from "@raceiq/shared/games/registry";
import * as THREE from "three/webgpu";
import { SceneOverlays } from "../../src/wireframe/SceneOverlays";
import type { SceneRuntimeConfig } from "../../src/wireframe/SceneRuntime";
import { createTireTrailResource, disposeTireTrailResource, updateTireTrailResource } from "../../src/wireframe/TireTrails";
import { DEFAULT_TOGGLES } from "../../src/wireframe-data";

let labelTexts: string[] = [];
let previousCanvas: PropertyDescriptor | undefined;
beforeEach(() => {
  registerGame(iracingAdapter);
  labelTexts = [];
  const context = new Proxy({}, {
    get: (_, key) => (text: string) => {
      if (key === "fillText") labelTexts.push(text);
      return key === "measureText" ? { width: 10 } : undefined;
    },
    set: () => true,
  });
  previousCanvas = Object.getOwnPropertyDescriptor(globalThis, "OffscreenCanvas");
  Object.defineProperty(globalThis, "OffscreenCanvas", { configurable: true, value: class { width = 0; height = 0; getContext() { return context; } } });
});
afterEach(() => {
  if (previousCanvas) Object.defineProperty(globalThis, "OffscreenCanvas", previousCanvas);
  else Reflect.deleteProperty(globalThis, "OffscreenCanvas");
});

type Frame = SceneRuntimeConfig["frame"];
const range = { min: 0, max: 100 };
const off: SceneRuntimeConfig["toggles"] = { ...DEFAULT_TOGGLES, track: false, grid: false, inputs: false, trails: false, wheelInfo: false, springs: false, drivetrain: false, dimensions: false, racingLine: false };
const baseConfig: SceneRuntimeConfig = {
  gameId: "iracing", frame: { values: {}, states: {}, freshness: {} }, telemetry: [], cursorIdx: 0, boundaries: null, toggles: off, viewPreset: "3/4",
  carModel: { modelPath: "", halfWheelbase: 1, halfFrontTrack: 0.75, halfRearTrack: 0.75, bodyLength: 4.5, tireRadius: 0.33, hasModel: false },
  modelOffsetX: 0, hideModelWheels: false, autoOrbit: false, fpsCap: 60, fmtTemp: String,
  suspThresholds: [[25, 65, 85], [25, 65, 85], [25, 65, 85], [25, 65, 85]], temperatureThresholds: { cold: 70, warm: 100, hot: 120 }, temperatureSemanticId: "tire.temperature.carcass.middle",
  temperatureLabels: { inner: "Inner", middle: "Middle", outer: "Outer", core: "Core", carcass: "Carcass", surface: "Surface" },
  wheelLabelMessages: { pitTemperature: "Pit temp", carcass: "Carcass", pitHealth: "Pit health", coldPressure: "Cold pressure", pressure: "Pressure", brake: "Brake", wearRate: "Wear/s", snapshotStale: "Stale" },
};

function withOverlays(check: (show: (frame: Frame, config?: Partial<SceneRuntimeConfig>) => void, scene: THREE.Scene) => void) {
  const scene = new THREE.Scene(), overlays = new SceneOverlays(scene, new THREE.PerspectiveCamera());
  let now = 0;
  try {
    check((frame, config) => overlays.update(frame, [frame], 0, { ...baseConfig, ...config }, null, now++, 0, 0, 600, range), scene);
  } finally { overlays.dispose(); }
}

test("springs mark the most loaded corner and disappear when they are turned off", () => withOverlays((show, scene) => {
  const dot = scene.children.find((object) => object instanceof THREE.Mesh && object.geometry.type === "SphereGeometry")!;
  const visibleGroups = () => scene.children.filter((object) => object instanceof THREE.Group && object.visible).length;
  const frame: Frame = { values: { "suspension.norm-suspension-travel": [0.8, 0.4, 0.4, 0.4] }, states: {}, freshness: {} };
  show(frame);
  const without = visibleGroups();
  expect(dot.visible).toBe(false);
  show(frame, { toggles: { ...off, springs: true } });
  expect(dot.visible).toBe(true);
  // Only the front left carries extra load: ahead of the centre, on the left, at the average travel's height.
  expect(dot.position.x).toBeCloseTo(0.8);
  expect(dot.position.y).toBeCloseTo(0.23);
  expect(dot.position.z).toBeCloseTo(-0.32);
  expect(visibleGroups()).toBeGreaterThan(without);
  show({ ...frame, values: { "suspension.norm-suspension-travel": [0.5, 0.5, 0.5, 0.5] } }, { toggles: { ...off, springs: true } });
  expect(dot.position.toArray().map((value) => Math.round(value * 1000) / 1000)).toEqual([0, 0.23, 0]);
  show(frame);
  expect(dot.visible).toBe(false);
  expect(visibleGroups()).toBe(without);
}));

test("the racing line shows only when it shares the car's position frame", () => {
  const path = Array.from({ length: 41 }, (_, index) => ({ x: 80 + index, z: 100 }));
  const boundaries = { leftEdge: [], rightEdge: [], centerLine: [], pitLane: null, coordSystem: "standard-xyz", raceLine: path };
  const frame: Frame = { values: { "suspension.norm-suspension-travel": [0.5, 0.5, 0.5, 0.5] }, states: {}, freshness: {} };
  const linesFor = (source: "native" | "measured" | "lap-fraction", racingLine: boolean) => {
    let lines = 0;
    withOverlays((show, scene) => {
      const visibleGroups = () => scene.children.filter((object) => object instanceof THREE.Group && object.visible).length;
      show(frame);
      const without = visibleGroups();
      show(frame, { toggles: { ...off, racingLine }, poses: [{ x: 100, z: 100, yaw: 0, source }], boundaries, measuredPath: path });
      lines = visibleGroups() - without;
    });
    return lines;
  };
  expect([linesFor("native", true), linesFor("measured", true), linesFor("lap-fraction", true), linesFor("native", false)]).toEqual([1, 1, 0, 0]);
});

test("wheel labels name a tire reading from the last pit stop and mark it when it is old", () => {
  const values = { "suspension.norm-suspension-travel": [0.5, 0.5, 0.5, 0.5], "tires.tire-wear": [0.9, 0.8, 0.7, 0.6] };
  const textsFor = (states: Frame["states"]) => {
    labelTexts = [];
    withOverlays((show, scene) => {
      show({ values, states, freshness: {} }, { toggles: { ...off, wheelInfo: true } });
      const sprites: THREE.Object3D[] = [];
      scene.traverse((object) => { if (object instanceof THREE.Sprite) sprites.push(object); });
      expect(sprites.map(({ visible }) => visible)).toEqual([true, true, true, true]);
      show({ values, states, freshness: {} });
      expect(sprites.map(({ visible }) => visible)).toEqual([false, false, false, false]);
    });
    return labelTexts;
  };
  const fresh = textsFor({});
  expect(["FL", "FR", "RL", "RR"].every((wheel) => fresh.includes(`${wheel} · Pit health`))).toBe(true);
  expect(fresh).not.toContain("Stale");
  expect(textsFor({ "tires.tire-wear": "stale" })).toContain("Stale");
});

test("a tire trail without recorded height stays level and skips samples in which the car stood still", () => {
  const model = baseConfig.carModel;
  const trail = createTireTrailResource(new THREE.Scene(), model);
  const at = (z: number): Frame => ({ values: { "motion.position-x": 0, "motion.position-z": z, "motion.yaw": 0 }, states: {}, freshness: {} });
  try {
    updateTireTrailResource(trail, [at(0), at(1), at(1), at(2)], 3, "iracing");
    expect(trail.mesh.count).toBe(8);
    const matrix = new THREE.Matrix4(), position = new THREE.Vector3();
    const middles = [0, 1].map((instance) => {
      trail.mesh.getMatrixAt(instance, matrix);
      return position.setFromMatrixPosition(matrix).toArray();
    });
    const [frontX, frontZ] = trail.offsets[0]!;
    // Two one-metre pieces behind the front left wheel, on the road below the car's centre.
    for (const [instance, along] of [[0, -1.5], [1, -0.5]] as const) {
      expect(middles[instance]![0]).toBeCloseTo(along + frontX, 5);
      expect(middles[instance]![1]).toBeCloseTo(-0.42, 5);
      expect(middles[instance]![2]).toBeCloseTo(frontZ, 5);
    }
    updateTireTrailResource(trail, [at(0), at(1)], 1, "iracing");
    expect(trail.mesh.count).toBe(0);
  } finally { disposeTireTrailResource(trail); }
});
