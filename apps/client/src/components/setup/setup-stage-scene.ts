import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { createCarBody, forgetCarBodyModel, loadCarBodyModel } from "@raceiq/scene-3d/wireframe/CarBody";
import { resolveCssColor } from "@raceiq/scene-3d/rendering/css-values";
import { DEMO_CAR } from "@raceiq/client-platform/models/car-models";
import type { SetupCarSource, SetupPart } from "@raceiq/setups/ui";
import { carPieces, createPartShape, regionBlock, regionTriangles, type PartShape } from "./part-shapes";

interface Model {
  halfWheelbase: number;
  halfFrontTrack: number;
  halfRearTrack: number;
  tireRadius: number;
}

interface CarFrame { model: Model; body: THREE.Box3 }

function wheelBox({ model, body }: CarFrame, x: number, z: number): THREE.Box3 {
  const r = model.tireRadius;
  return new THREE.Box3(new THREE.Vector3(x - r * 1.08, body.min.y, z - 0.24), new THREE.Vector3(x + r * 1.08, body.min.y + r * 2.1, z + 0.24));
}

/** Full-width slice of the body; `y0` and `y1` are shares of its height. */
function spanBox({ body }: CarFrame, x0: number, x1: number, y0: number, y1: number): THREE.Box3 {
  const h = body.max.y - body.min.y;
  return new THREE.Box3(new THREE.Vector3(x0, body.min.y + h * y0, body.min.z), new THREE.Vector3(x1, body.min.y + h * y1, body.max.z));
}

function narrowed(box: THREE.Box3, halfWidth: number): THREE.Box3 {
  box.min.z = -halfWidth;
  box.max.z = halfWidth;
  return box;
}

function floorBox(car: CarFrame, x0: number, x1: number): THREE.Box3 {
  return narrowed(spanBox(car, x0, x1, 0, 0.16), Math.min(car.model.halfFrontTrack, car.model.halfRearTrack) - 0.2);
}

function fuelBox(car: CarFrame): THREE.Box3 {
  const { halfWheelbase, halfRearTrack, tireRadius } = car.model;
  return narrowed(spanBox(car, -halfWheelbase + tireRadius + 0.05, -halfWheelbase + tireRadius + 0.5, 0.15, 0.42), halfRearTrack * 0.6);
}

/** Regions come from wheelbase, track and body size, so no per-model part names are needed. +x is forward, +z is right. */
const PART_BOXES: Record<SetupPart, (car: CarFrame) => THREE.Box3> = {
  wheelFL: (car) => wheelBox(car, car.model.halfWheelbase, -car.model.halfFrontTrack),
  wheelFR: (car) => wheelBox(car, car.model.halfWheelbase, car.model.halfFrontTrack),
  wheelRL: (car) => wheelBox(car, -car.model.halfWheelbase, -car.model.halfRearTrack),
  wheelRR: (car) => wheelBox(car, -car.model.halfWheelbase, car.model.halfRearTrack),
  frontAxle: (car) => spanBox(car, car.model.halfWheelbase - 0.4, car.model.halfWheelbase + 0.4, 0, 0.55),
  rearAxle: (car) => spanBox(car, -car.model.halfWheelbase - 0.4, -car.model.halfWheelbase + 0.4, 0, 0.55),
  frontWing: (car) => spanBox(car, car.model.halfWheelbase + 0.4, car.body.max.x, 0, 0.14),
  rearWing: (car) => spanBox(car, car.body.min.x, -car.model.halfWheelbase - 0.25, 0.68, 1.1),
  frontFloor: (car) => floorBox(car, 0, car.body.max.x),
  rearFloor: (car) => floorBox(car, car.body.min.x, 0),
  cockpit: (car) => spanBox(car, -0.5, 0.6, 0.5, 1),
  fuel: fuelBox,
};

/** Why the bundled body stands in for the game's own car. */
export type StandInReason = "missing" | "failed" | "no-car";

export interface SetupStage {
  standIn: StandInReason | null;
  highlight(parts: readonly SetupPart[], partCanvas?: HTMLCanvasElement | null): void;
  dispose(): void;
}

interface StageCar {
  model: Model;
  /** Shown as is: the game's own materials, or one grey paint for the bundled body. */
  body: THREE.Object3D;
  standIn: StandInReason | null;
  dispose(): void;
}

let installedCarPath: string | null = null;

/** Installed cars take hundreds of megabytes, so only the latest stays in memory. */
function loadInstalledModel(path: string) {
  if (installedCarPath && installedCarPath !== path) forgetCarBodyModel(installedCarPath);
  installedCarPath = path;
  return loadCarBodyModel(path);
}

/** The car from the player's own game install, with its materials, rims and tyres. */
async function loadInstalledCar(url: string): Promise<StageCar> {
  const { scene } = await loadInstalledModel(url);
  const chassis = scene.userData.installedChassis as Partial<Model & { frontTireRadius: number }> | undefined;
  if (!chassis?.halfWheelbase || !chassis.halfFrontTrack || !chassis.halfRearTrack || !chassis.frontTireRadius) throw new Error("Installed car has no chassis dimensions");
  // Geometry and materials stay owned by the model cache.
  const { halfWheelbase, halfFrontTrack, halfRearTrack, frontTireRadius } = chassis;
  return { model: { halfWheelbase, halfFrontTrack, halfRearTrack, tireRadius: frontTireRadius }, body: scene.clone(true), standIn: null, dispose() {} };
}

/** Why the installed car could not be shown; the server answers 404 when the car, or the game, is not installed. */
function standInReason(error: unknown): StandInReason {
  const response = (error as { response?: Response } | null)?.response;
  // An unread body keeps its connection open.
  void response?.body?.cancel();
  return response?.status === 404 ? "missing" : "failed";
}

async function loadBundledCar(standIn: StandInReason | null): Promise<StageCar> {
  const solid = await createCarBody(DEMO_CAR, "solid", 0, false, { preserveNativeWheels: true });
  const paint = new THREE.MeshStandardMaterial({ color: 0x5b5e63, metalness: 0.55, roughness: 0.42, side: THREE.DoubleSide });
  solid.root.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) (child as THREE.Mesh).material = paint;
  });
  return { model: DEMO_CAR, body: solid.root, standIn, dispose() { paint.dispose(); solid.dispose(); } };
}

/** An installed game's own files come first; the bundled body then only stands in when they cannot be used. */
async function loadCar(carId: string | null, source: SetupCarSource): Promise<StageCar> {
  if (source.kind === "generic") return loadBundledCar(null);
  if (!carId) return loadBundledCar("no-car");
  return loadInstalledCar(source.url(carId)).catch((error: unknown) => loadBundledCar(standInReason(error)));
}

/** Keeps textures sharp on panels seen at a shallow angle. */
function sharpenTextures(root: THREE.Object3D, anisotropy: number): void {
  root.traverse((child) => {
    if (!(child as THREE.Mesh).isMesh) return;
    for (const material of [(child as THREE.Mesh).material].flat()) {
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) value.anisotropy = anisotropy;
    }
  });
}

/** World-space vertex positions of every mesh, for placing the pointer on real geometry. */
function bodyVertices(root: THREE.Object3D): Float32Array {
  const placed: { position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute; matrix: THREE.Matrix4 }[] = [];
  root.traverse((child) => {
    if (!(child as THREE.Mesh).isMesh) return;
    const position = (child as THREE.Mesh).geometry.getAttribute("position");
    // Primitives of one mesh share a position buffer.
    if (!placed.some((other) => other.position === position && other.matrix.equals(child.matrixWorld))) placed.push({ position, matrix: child.matrixWorld });
  });
  const out = new Float32Array(placed.reduce((sum, { position }) => sum + position.count, 0) * 3);
  const point = new THREE.Vector3();
  let at = 0;
  for (const { position, matrix } of placed) {
    for (let i = 0; i < position.count; i++, at += 3) point.fromBufferAttribute(position, i).applyMatrix4(matrix).toArray(out, at);
  }
  return out;
}

/** Dark asphalt with painted lines and distant lamps, fading to black. */
function createTrackSet(body: THREE.Box3) {
  const root = new THREE.Group();
  const line = new THREE.MeshBasicMaterial({ color: 0x4a4a4a });
  const plane = new THREE.PlaneGeometry(1, 1);
  const floor = body.min.y + 0.004;
  for (const [z, width] of [[-2.6, 0.12], [2.6, 0.12], [-7.5, 0.1], [7.5, 0.1]]) {
    const mesh = new THREE.Mesh(plane, line);
    mesh.rotation.x = -Math.PI / 2;
    mesh.scale.set(60, width!, 1);
    mesh.position.set(0, floor, z!);
    root.add(mesh);
  }
  return { root, dispose() { line.dispose(); plane.dispose(); } };
}

/** Most the car turns toward a highlighted part, in radians. */
const MAX_TURN = 0.25;
/** Share of the remaining turn made per second, so slow graphics finish the turn as soon as fast ones. */
const TURN_RATE = 7.7;

const wrapAngle = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

/** Waits for the graphics card without holding up the page; weak ones need seconds for the first picture. */
async function drawingDone(renderer: THREE.WebGLRenderer): Promise<void> {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!fence) return;
  gl.flush();
  while (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) await new Promise((resolve) => setTimeout(resolve, 16));
  gl.deleteSync(fence);
}

/** Mounts the car in `host` and keeps `lead` and `dot` pointing at the highlighted part. */
export async function createSetupStage(host: HTMLElement, lead: SVGPathElement, dot: SVGCircleElement, carId: string | null, carSource: SetupCarSource, cancelled: () => boolean): Promise<SetupStage | null> {
  const car = await loadCar(carId, carSource);
  if (cancelled()) {
    car.dispose();
    return null;
  }
  const { model } = car;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  host.append(renderer.domElement);
  renderer.domElement.className = "block h-full w-full cursor-grab active:cursor-grabbing [mask-image:linear-gradient(to_right,transparent,black_12%,black_88%,transparent)]";
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const environment = pmrem.fromScene(new RoomEnvironment(), 0.03);
  scene.environment = environment.texture;
  scene.environmentIntensity = 0.7;
  scene.fog = new THREE.Fog(0x000000, 9, 22);
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(2, 5, 3);
  scene.add(key);

  sharpenTextures(car.body, renderer.capabilities.getMaxAnisotropy());
  scene.add(car.body);
  car.body.updateMatrixWorld(true);
  const body = new THREE.Box3().setFromObject(car.body);
  const vertices = bodyVertices(car.body);
  // Antennas and cameras stand above the bodywork; part heights are fractions of the bodywork itself.
  const heights = Float32Array.from({ length: Math.ceil(vertices.length / 30) }, (_, i) => vertices[i * 30 + 1]!).sort();
  body.max.y = heights[Math.floor(heights.length * 0.998)] ?? body.max.y;
  const set = createTrackSet(body);
  scene.add(set.root);

  /** Highlighted parts, drawn over the finished car so those on the far side show without turning it. */
  const overlay = new THREE.Scene();
  const accent = resolveCssColor("var(--app-accent)");
  const fill = new THREE.MeshStandardMaterial({ color: accent, roughness: 0.6, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const line = new THREE.LineBasicMaterial({ color: accent, toneMapped: false });
  overlay.environment = environment.texture;
  overlay.environmentIntensity = 0.25;
  const pieces = carPieces(car.body);
  const shapes = new Map<SetupPart, PartShape>();
  const partShape = (part: SetupPart) => {
    let shape = shapes.get(part);
    if (!shape) {
      const region = PART_BOXES[part]({ model, body });
      // No car model contains its fuel tank.
      shape = createPartShape(part === "fuel" ? regionBlock(region) : regionTriangles(pieces, region), fill, line);
      shapes.set(part, shape);
      overlay.add(shape.root);
    }
    return shape;
  };

  const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 60);
  const target = body.getCenter(new THREE.Vector3());
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(target);
  controls.enablePan = false;
  controls.enableZoom = false;
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI / 2 - 0.04;
  const length = body.max.x - body.min.x;
  const distance = length * 1.62;
  camera.position.set(target.x - distance * 0.55, target.y + 1.1, target.z - distance * 0.8);
  controls.update();
  // The driver's own view; highlights turn a little away from it and never add up.
  let home = controls.getAzimuthalAngle();
  let heading: number | null = null;
  let dragging = false;
  controls.addEventListener("start", () => { dragging = true; heading = null; });
  controls.addEventListener("end", () => { dragging = false; home = controls.getAzimuthalAngle(); });

  /** The picture no longer matches the scene; without it an idle stage costs no drawing. */
  let stale = true;
  const anchor = new THREE.Vector3();
  const projected = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const resize = new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = host;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    // Keeps the whole car in frame at any shape: about as wide as its length plus a margin.
    const halfWidth = (length * 0.58) / distance;
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.max(halfWidth / camera.aspect, 0.2)));
    camera.updateProjectionMatrix();
    stale = true;
  });
  resize.observe(host);
  const drawStage = () => {
    renderer.render(scene, camera);
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(overlay, camera);
    renderer.autoClear = true;
  };
  let previous = 0;
  renderer.setAnimationLoop((now) => {
    const seconds = (now - previous) / 1000;
    previous = now;
    if (heading !== null) {
      const turn = wrapAngle(heading - controls.getAzimuthalAngle());
      if (Math.abs(turn) < 0.004) heading = null;
      camera.position.sub(target).applyAxisAngle(up, turn * (1 - Math.exp(-TURN_RATE * seconds))).add(target);
    }
    if (!controls.update() && !stale) return;
    stale = false;
    drawStage();
    projected.copy(anchor).project(camera);
    const x = ((projected.x + 1) / 2) * host.clientWidth;
    const y = ((1 - projected.y) / 2) * host.clientHeight;
    lead.setAttribute("d", `M${x} ${y}V${host.clientHeight - 9}M${x - 5} ${host.clientHeight - 9}h10l-5 8z`);
    dot.setAttribute("cx", String(x));
    dot.setAttribute("cy", String(y));
  });

  const partCamera = new THREE.PerspectiveCamera(24, 1, 0.05, 60);
  /** Draws the highlighted parts alone in a corner of the frame and copies them out, before the next frame replaces it. */
  const drawPart = (canvas: HTMLCanvasElement, box: THREE.Box3) => {
    const context = canvas.getContext("2d");
    if (!context) return;
    const center = box.getCenter(new THREE.Vector3());
    const radius = box.getSize(new THREE.Vector3()).length() / 2;
    const size = renderer.getSize(new THREE.Vector2());
    const fit = Math.min(size.x / canvas.width, size.y / canvas.height);
    const width = Math.floor(canvas.width * fit);
    const height = Math.floor(canvas.height * fit);
    partCamera.aspect = width / height;
    const distance = radius / Math.sin(THREE.MathUtils.degToRad(partCamera.fov / 2));
    partCamera.position.set(Math.sign(center.x) * 0.72 || 0.72, 0.42, center.z > 0.3 ? 0.75 : -0.75).normalize().multiplyScalar(distance).add(center);
    partCamera.lookAt(center);
    partCamera.updateProjectionMatrix();
    renderer.setViewport(0, 0, width, height);
    renderer.clear();
    renderer.render(overlay, partCamera);
    const ratio = renderer.getPixelRatio();
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(renderer.domElement, 0, (size.y - height) * ratio, width * ratio, height * ratio, 0, 0, canvas.width, canvas.height);
    renderer.setViewport(0, 0, size.x, size.y);
    drawStage();
  };

  const stage: SetupStage = {
    standIn: car.standIn,
    highlight(parts, partCanvas) {
      stale = true;
      for (const { root } of shapes.values()) root.visible = false;
      const shown = parts.map(partShape);
      for (const { root } of shown) root.visible = true;
      if (!shown.length) return;
      shown[0]!.bounds.getCenter(anchor);
      if (partCanvas) drawPart(partCanvas, shown.reduce((all, { bounds }) => all.union(bounds), new THREE.Box3()));
      if (dragging) return;
      const facing = Math.atan2(anchor.x > 0.3 ? 1 : -1, anchor.z > 0.3 ? 1 : -1);
      heading = home + THREE.MathUtils.clamp(wrapAngle(facing - home), -MAX_TURN, MAX_TURN);
    },
    dispose() {
      renderer.setAnimationLoop(null);
      resize.disconnect();
      controls.dispose();
      shapes.forEach((shape) => shape.dispose());
      fill.dispose();
      line.dispose();
      set.dispose();
      environment.dispose();
      pmrem.dispose();
      renderer.dispose();
      // The cached car model keeps references to this renderer, so its GPU memory is only freed with the context.
      renderer.forceContextLoss();
      car.dispose();
      renderer.domElement.remove();
    },
  };
  drawStage();
  await drawingDone(renderer);
  if (!cancelled()) return stage;
  stage.dispose();
  return null;
}

