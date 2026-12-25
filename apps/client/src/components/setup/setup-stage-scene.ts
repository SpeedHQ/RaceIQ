import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { createCarBody, loadCarBodyModel } from "@raceiq/scene-3d/wireframe/CarBody";
import { DEMO_CAR } from "@raceiq/client-platform/models/car-models";
import type { SetupPart } from "@raceiq/setups/ui";

interface Model {
  halfWheelbase: number;
  halfFrontTrack: number;
  halfRearTrack: number;
  tireRadius: number;
}

/** Regions come from wheelbase, track and body size, so no per-model part names are needed. +x is forward, +z is right. */
function partBox(part: SetupPart, model: Model, body: THREE.Box3): THREE.Box3 {
  const r = model.tireRadius;
  const wheel = (x: number, z: number) => new THREE.Box3(new THREE.Vector3(x - r * 1.08, body.min.y, z - 0.24), new THREE.Vector3(x + r * 1.08, body.min.y + r * 2.1, z + 0.24));
  const span = (x0: number, x1: number, y0: number, y1: number) => {
    const h = body.max.y - body.min.y;
    return new THREE.Box3(new THREE.Vector3(x0, body.min.y + h * y0, body.min.z), new THREE.Vector3(x1, body.min.y + h * y1, body.max.z));
  };
  const floor = (x0: number, x1: number) => {
    const box = span(x0, x1, 0, 0.16);
    const inner = Math.min(model.halfFrontTrack, model.halfRearTrack) - 0.2;
    box.min.z = -inner;
    box.max.z = inner;
    return box;
  };
  const wb = model.halfWheelbase;
  switch (part) {
    case "wheelFL": return wheel(wb, -model.halfFrontTrack);
    case "wheelFR": return wheel(wb, model.halfFrontTrack);
    case "wheelRL": return wheel(-wb, -model.halfRearTrack);
    case "wheelRR": return wheel(-wb, model.halfRearTrack);
    case "frontAxle": return span(wb - 0.4, wb + 0.4, 0, 0.55);
    case "rearAxle": return span(-wb - 0.4, -wb + 0.4, 0, 0.55);
    case "frontWing": return span(wb + 0.45, body.max.x, 0, 0.3);
    case "rearWing": return span(body.min.x, -wb - 0.25, 0.68, 1.1);
    case "frontFloor": return floor(0, body.max.x);
    case "rearFloor": return floor(body.min.x, 0);
    case "cockpit": return span(-0.5, 0.6, 0.5, 1);
    case "fuel": return span(-wb + 0.05, -0.5, 0.15, 0.6);
  }
}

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
  /** Same geometry, for the highlight's wire material. */
  wire: THREE.Object3D;
  standIn: StandInReason | null;
  dispose(): void;
}

/** The car from the player's own AC Evo install, with its materials, rims and tyres. */
async function loadInstalledCar(carId: string): Promise<StageCar> {
  const { scene } = await loadCarBodyModel(`/api/replay/evo-scene/car.glb?detail=full&carId=${encodeURIComponent(carId)}`);
  const chassis = scene.userData.installedChassis as Partial<Model & { frontTireRadius: number }> | undefined;
  if (!chassis?.halfWheelbase || !chassis.halfFrontTrack || !chassis.halfRearTrack || !chassis.frontTireRadius) throw new Error("Installed car has no chassis dimensions");
  // Geometry and materials stay owned by the model cache.
  const { halfWheelbase, halfFrontTrack, halfRearTrack, frontTireRadius } = chassis;
  return { model: { halfWheelbase, halfFrontTrack, halfRearTrack, tireRadius: frontTireRadius }, body: scene.clone(true), wire: scene.clone(true), standIn: null, dispose() {} };
}

/** The server answers 404 when the car, or the game, is not installed. */
const isMissing = (reason: unknown) => (reason as { response?: Response } | null)?.response?.status === 404;

async function loadBundledCar(standIn: StandInReason): Promise<StageCar> {
  const [solid, wire] = await Promise.all([
    createCarBody(DEMO_CAR, "solid", 0, false, { preserveNativeWheels: true }),
    createCarBody(DEMO_CAR, "wire", 0),
  ]);
  const paint = new THREE.MeshStandardMaterial({ color: 0x5b5e63, metalness: 0.55, roughness: 0.42, side: THREE.DoubleSide });
  solid.root.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) (child as THREE.Mesh).material = paint;
  });
  return { model: DEMO_CAR, body: solid.root, wire: wire.root, standIn, dispose() { paint.dispose(); solid.dispose(); wire.dispose(); } };
}

/** The game's own files come first; the bundled body only stands in when they cannot be used. */
async function loadCar(carId: string | null): Promise<StageCar> {
  if (!carId) return loadBundledCar("no-car");
  return loadInstalledCar(carId).catch((reason: unknown) => loadBundledCar(isMissing(reason) ? "missing" : "failed"));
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
  const lamp = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
  const plane = new THREE.PlaneGeometry(1, 1);
  const sphere = new THREE.SphereGeometry(0.05, 10, 8);
  const floor = body.min.y + 0.004;
  for (const [z, width] of [[-2.6, 0.12], [2.6, 0.12], [-7.5, 0.1], [7.5, 0.1]]) {
    const mesh = new THREE.Mesh(plane, line);
    mesh.rotation.x = -Math.PI / 2;
    mesh.scale.set(60, width!, 1);
    mesh.position.set(0, floor, z!);
    root.add(mesh);
  }
  for (const side of [-1, 1]) {
    for (let i = -3; i <= 3; i++) {
      const mesh = new THREE.Mesh(sphere, lamp);
      mesh.position.set(i * 4.5, body.min.y + 2.1 + (i % 2) * 0.25, side * 14);
      root.add(mesh);
    }
  }
  return { root, dispose() { line.dispose(); lamp.dispose(); plane.dispose(); sphere.dispose(); } };
}

/** Mounts the car in `host` and keeps `lead` and `dot` pointing at the highlighted part. */
export async function createSetupStage(host: HTMLElement, lead: SVGPathElement, dot: SVGCircleElement, carId: string | null, cancelled: () => boolean): Promise<SetupStage | null> {
  const car = await loadCar(carId);
  if (cancelled()) {
    car.dispose();
    return null;
  }
  const { model } = car;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.localClippingEnabled = true;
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

  const highlights: { root: THREE.Object3D; planes: THREE.Plane[]; material: THREE.MeshBasicMaterial }[] = [];
  for (let slot = 0; slot < 4; slot++) {
    const planes = [new THREE.Plane(new THREE.Vector3(1, 0, 0)), new THREE.Plane(new THREE.Vector3(-1, 0, 0)), new THREE.Plane(new THREE.Vector3(0, 1, 0)), new THREE.Plane(new THREE.Vector3(0, -1, 0)), new THREE.Plane(new THREE.Vector3(0, 0, 1)), new THREE.Plane(new THREE.Vector3(0, 0, -1))];
    const material = new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.3, depthWrite: false, clippingPlanes: planes, polygonOffset: true, polygonOffsetFactor: -1 });
    const root = slot === 0 ? car.wire : car.wire.clone(true);
    root.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) (child as THREE.Mesh).material = material;
    });
    root.visible = false;
    scene.add(root);
    highlights.push({ root, planes, material });
  }

  const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 60);
  const target = body.getCenter(new THREE.Vector3());
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(target);
  controls.enablePan = false;
  controls.enableZoom = false;
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI / 2 - 0.04;
  let azimuth: number | null = null;
  controls.addEventListener("start", () => { azimuth = null; });
  const length = body.max.x - body.min.x;
  const distance = length * 1.62;
  camera.position.set(target.x - distance * 0.55, target.y + 1.1, target.z - distance * 0.8);
  controls.update();

  const anchor = new THREE.Vector3();
  const offset = new THREE.Vector3();
  const spherical = new THREE.Spherical();
  const resize = new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = host;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    // Keeps the whole car in frame at any shape: about as wide as its length plus a margin.
    const halfWidth = (length * 0.58) / distance;
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.max(halfWidth / camera.aspect, 0.2)));
    camera.updateProjectionMatrix();
  });
  resize.observe(host);
  renderer.setAnimationLoop(() => {
    if (azimuth !== null) {
      offset.copy(camera.position).sub(target);
      spherical.setFromVector3(offset);
      const turn = Math.atan2(Math.sin(azimuth - spherical.theta), Math.cos(azimuth - spherical.theta));
      if (Math.abs(turn) < 0.004) azimuth = null;
      spherical.theta += turn * 0.12;
      camera.position.copy(target).add(offset.setFromSpherical(spherical));
    }
    controls.update();
    renderer.render(scene, camera);
    offset.copy(anchor).project(camera);
    const x = ((offset.x + 1) / 2) * host.clientWidth;
    const y = ((1 - offset.y) / 2) * host.clientHeight;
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
    car.body.visible = set.root.visible = false;
    renderer.setViewport(0, 0, width, height);
    renderer.clear();
    renderer.render(scene, partCamera);
    const ratio = renderer.getPixelRatio();
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(renderer.domElement, 0, (size.y - height) * ratio, width * ratio, height * ratio, 0, 0, canvas.width, canvas.height);
    car.body.visible = set.root.visible = true;
    renderer.setViewport(0, 0, size.x, size.y);
    renderer.render(scene, camera);
  };

  return {
    standIn: car.standIn,
    highlight(parts, partCanvas) {
      const boxes = parts.map((part) => partBox(part, model, body));
      highlights.forEach(({ root, planes }, index) => {
        const box = boxes[index];
        root.visible = box !== undefined;
        if (!box) return;
        [-box.min.x, box.max.x, -box.min.y, box.max.y, -box.min.z, box.max.z].forEach((constant, i) => { planes[i].constant = constant; });
      });
      if (!boxes.length) return;
      const found = boxes.map((box) => {
        const tight = new THREE.Box3();
        const point = new THREE.Vector3();
        for (let i = 0; i < vertices.length; i += 3) if (box.containsPoint(point.fromArray(vertices, i))) tight.expandByPoint(point);
        return tight.isEmpty() ? box : tight;
      });
      found[0]!.getCenter(anchor);
      if (partCanvas) drawPart(partCanvas, found.reduce((all, box) => all.union(box), new THREE.Box3()));
      // Turn the car so the part faces the driver; a drag cancels the turn.
      const front = anchor.x > 0.3;
      const right = anchor.z > 0.3;
      azimuth = Math.atan2(front ? 0.72 : -0.72, right ? 0.7 : -0.7);
    },
    dispose() {
      renderer.setAnimationLoop(null);
      resize.disconnect();
      controls.dispose();
      highlights.forEach(({ material, root }) => { material.dispose(); root.removeFromParent(); });
      set.dispose();
      environment.dispose();
      pmrem.dispose();
      renderer.dispose();
      car.dispose();
      renderer.domElement.remove();
    },
  };
}

