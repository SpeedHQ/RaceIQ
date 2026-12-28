import type { RecordedSpectateLap, ReplaySession, SpectateController, SpectateSample } from "@raceiq/lap-replay-contracts";
import type { CarModelEnrichment } from "@raceiq/scene-3d/model-types";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { installRendererTheme } from "@raceiq/scene-3d/rendering/css-values";
import type { GameId } from "@raceiq/shared/games/ids";
import { spyOn } from "bun:test";
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import type { TrackMapBoundaries } from "../../contracts/host";
import { SpectateSceneRuntime } from "../../ui/SpectateSceneRuntime";
import { createSpectateController } from "../../ui/spectate-replay";
import { SpectateSceneOrbitSurface } from "../../ui/spectate-scene-worker-input";

initGameAdapters();

const TRACK_RADIUS = 200;
const HZ = 20;
const THEME_TOKENS = [
  "--app-text", "--app-text-muted", "--app-surface", "--app-bg", "--app-border", "--app-accent", "--comparison-lap-a", "--comparison-lap-b",
  "--track-racing-line", "--track-start", "--status-warning", "--ch-throttle", "--ch-brake",
];

/** Every 2D drawing call succeeds and paints nothing. */
const blankContext = new Proxy({}, {
  get: (_, key) => () => key === "measureText" ? { width: 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }
    : key === "getImageData" ? { data: [128, 128, 128, 255] } : undefined,
  set: () => true,
});
class BlankCanvas {
  width: number;
  height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
  getContext() { return blankContext; }
}

/** One lap of a 200 m circle at a steady speed, in seconds; a hole leaves out the samples between its two times. */
export function circleLap(duration: number, { hole, values = {} }: { hole?: [number, number]; values?: Record<string, unknown> } = {}): RecordedSpectateLap {
  const samples = Array.from({ length: Math.round(duration * HZ) + 1 }, (_, index): SpectateSample => {
    const time = index / HZ, angle = 2 * Math.PI * time / duration;
    return {
      time, distance: angle * TRACK_RADIUS, run: 0,
      values: {
        "motion.position-x": 1000 + TRACK_RADIUS * Math.cos(angle), "motion.position-y": 5, "motion.position-z": 500 + TRACK_RADIUS * Math.sin(angle),
        "motion.yaw": -angle, "motion.speed": 2 * Math.PI * TRACK_RADIUS / duration, "inputs.accel": 1, "inputs.brake": 0, ...values,
      },
    };
  }).filter(({ time }) => !hole || time <= hole[0] || time >= hole[1]);
  return { samples, duration, distance: 2 * Math.PI * TRACK_RADIUS, hasProgress: true, replay: { lapId: 1, envelopes: [], requestedSemanticIds: [] } };
}

const circleTrack: TrackMapBoundaries = (() => {
  const ring = (radius: number) => Array.from({ length: 121 }, (_, index) => {
    const angle = 2 * Math.PI * index / 120;
    return { x: 1000 + radius * Math.cos(angle), z: 500 + radius * Math.sin(angle) };
  });
  return { leftEdge: ring(TRACK_RADIUS - 6), rightEdge: ring(TRACK_RADIUS + 6), centerLine: ring(TRACK_RADIUS), pitLane: null, coordSystem: "forza" };
})();

interface SceneOptions {
  gameId?: GameId;
  carIds?: [string, string];
  laps?: [RecordedSpectateLap, RecordedSpectateLap | null];
  catalogPath?: string;
  /** Whether the server has a file at this address; every catalog model exists by default. */
  serves?: (path: string) => boolean;
}

/** The real 3D scene on a clock the test moves, with a renderer that draws nothing. */
export async function openScene({ gameId = "fm-2023", carIds = ["1", "2"], laps = [circleLap(20), circleLap(22)], catalogPath = "/models/catalog.glb", serves = () => true }: SceneOptions = {}) {
  const restores: (() => void)[] = [];
  const replaceGlobal = (name: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    restores.push(() => previous ? Object.defineProperty(globalThis, name, previous) : Reflect.deleteProperty(globalThis, name));
  };
  let now = 1000, nextFrame = 1;
  const frames = new Map<number, FrameRequestCallback>();
  replaceGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(nextFrame, callback);
    return nextFrame++;
  });
  replaceGlobal("cancelAnimationFrame", (id: number) => { frames.delete(id); });
  replaceGlobal("OffscreenCanvas", BlankCanvas);
  const clock = spyOn(performance, "now").mockImplementation(() => now);
  restores.push(() => clock.mockRestore());

  const requested: string[] = [];
  const models = spyOn(GLTFLoader.prototype, "loadAsync").mockImplementation(async (path) => {
    requested.push(path);
    if (!serves(path)) throw new Error("404");
    const scene = new THREE.Group();
    scene.userData.installedChassis = { halfWheelbase: 1.4, halfFrontTrack: 0.8, halfRearTrack: 0.8, bodyLength: 4.6 };
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(4.6, 1.2, 1.9), new THREE.MeshBasicMaterial()));
    return { scene } as unknown as GLTF;
  });
  restores.push(() => models.mockRestore());

  installRendererTheme(Object.fromEntries(THEME_TOKENS.map((token) => [token, "#808080"])));
  let draws = 0;
  const renderer = {
    info: { autoReset: true, reset() {} }, backend: {}, autoClear: true,
    init: async () => {}, render: () => { draws++; }, setDrawingBufferSize() {}, setRenderTarget() {}, clearDepth() {}, dispose() {},
  };
  const createRenderer = spyOn(SpectateSceneRuntime.prototype as unknown as { createRenderer(): unknown }, "createRenderer").mockImplementation(() => renderer);
  restores.push(() => createRenderer.mockRestore());

  const [a, b] = laps;
  const pair = { gameId, a, b, comparison: { lapA: { carId: carIds[0] }, lapB: b ? { carId: carIds[1] } : null } } as unknown as ReplaySession;
  const controller: SpectateController = createSpectateController(a, b);
  controller.setActive(true);
  const captures: { pointerId: number; capture: boolean }[] = [];
  const orbit = new SpectateSceneOrbitSurface((pointerId, capture) => captures.push({ pointerId, capture }));
  orbit.resize({ width: 800, height: 600, left: 0, top: 0, dpr: 1 });
  const dataset: Record<string, string> = {};
  const errors: string[] = [];
  const zoom = { position: NaN, available: false };
  const ready = Promise.withResolvers<void>();
  const model = { modelPath: catalogPath, hasModel: true, halfWheelbase: 1.4, halfFrontTrack: 0.8, halfRearTrack: 0.8, bodyLength: 4.6, tireRadius: 0.34 } as CarModelEnrichment & { hasModel: boolean };
  const runtime = new SpectateSceneRuntime(
    { canvas: { width: 800, height: 600 } as OffscreenCanvas, orbitElement: orbit.element, publishDataset: (changed) => Object.assign(dataset, changed), publishMeasure() {} },
    pair, controller, () => {}, (message) => { errors.push(message); }, (position, available) => Object.assign(zoom, { position, available }), false, 1000,
    { loadCarModelConfigs: async () => { queueMicrotask(ready.resolve); }, resolveCarModelSelection: () => ({ model, label: "generic" }) },
  );
  runtime.setOutline(circleTrack.centerLine, circleTrack);
  runtime.resize(800, 600, 1);
  await ready.promise;

  /** Moves the clock and runs every frame that was waiting for it. */
  const frame = async (milliseconds = 50) => {
    now += milliseconds;
    const waiting = [...frames.values()];
    frames.clear();
    for (const callback of waiting) callback(now);
    await Promise.resolve();
    await Promise.resolve();
  };
  for (let turn = 0; turn < 50 && !dataset.rendererBackend; turn++) await Promise.resolve();
  await frame();
  return {
    runtime, controller, orbit, dataset, requested, errors, captures, zoom, frame,
    draws: () => draws,
    number: (name: string) => Number(dataset[name]),
    /** Turns the mouse wheel over the middle of the scene; negative zooms in. */
    wheel: (deltaY: number, ctrlKey = false) => orbit.dispatch({ type: "wheel", clientX: 400, clientY: 300, deltaMode: 0, deltaY, ctrlKey }),
    settle: async () => { for (let turn = 0; turn < 20; turn++) await frame(); },
    dispose: async () => {
      controller.dispose();
      await runtime.dispose();
      for (const restore of restores.reverse()) restore();
    },
  };
}
