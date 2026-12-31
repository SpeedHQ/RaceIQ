import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { WebGPURenderer } from "three/webgpu";
import { venueSky } from "@raceiq/scene-3d/rendering/venue-sky";
import type { VenueSource } from "@raceiq/scene-3d/rendering/venue-source";
import type { VenueRequest } from "@raceiq/scene-3d/rendering/venue-stream";
import type { GameId } from "@raceiq/shared/games/ids";
import type { RacingLinePhase } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { CornerAdvice } from "../../../coaching/coaching-model";
import { differsFromTarget } from "../../../coaching/coaching-text";
import { applyView, fitCamera, type Insets, type SceneView } from "./camera-fit";
import { type CoachTrack, type RoadEdges, samplePath, valueAt } from "./coach-path";
import { CoachingCar } from "./coaching-car";
import { CoachingScenery } from "./coaching-scenery";
import { buildTimeline, type CornerStretch, cornerStretch, distanceAtTime, type Timeline } from "./corner-timeline";
import { BRAKE_COLOR, clearObjects, createApexMark, createGate, createLines, createRoad, createStartLine, createZone, THROTTLE_COLOR, YOUR_POINT_COLOR } from "./scene-objects";

export type CoachingCamera = "corner" | "drive" | "lap";
export type Pedal = "brake" | "coast" | "partial" | "full";

export interface CarReading {
  speedMps: number;
  pedal: Pedal;
}

interface PlaybackSnapshot {
  camera: CoachingCamera;
  playing: boolean;
  /** Share of the corner driven so far. */
  progress: number;
  you: CarReading | null;
  target: CarReading | null;
}

type PathSample = ReturnType<typeof samplePath>;
type DrivenPath = NonNullable<CoachTrack["driven"]>;
type SpeedPath = CoachTrack["target"] | DrivenPath;
type EdgedTrack = CoachTrack & { edges: RoadEdges };

interface CoachingView {
  track: CoachTrack;
  corners: readonly CornerAdvice[];
  corner: CornerAdvice | null;
  /** Corners that share the selected corner's habit. */
  marked: readonly number[];
}

interface Drive {
  stretch: CornerStretch;
  you: Timeline | null;
  target: Timeline;
  seconds: number;
}

/** Where both cars are at one moment of the drive. */
interface CarPlaces {
  target: PathSample;
  you: PathSample | null;
  /** How far your car is, or the target car when there is no lap to drive. */
  distance: number;
}

interface CameraMove {
  from: { position: THREE.Vector3; target: THREE.Vector3 };
  to: { position: THREE.Vector3; target: THREE.Vector3 };
  startedAt: number;
}

const BACKDROP = 0x0b0c0d;
const PHONE_PX = 760;
const CAMERA_MOVE_MS = 650;
const TARGET_PEDAL: Record<RacingLinePhase, Pedal> = { brake: "brake", corner: "coast", throttle: "full", full: "full" };

function yourPedal(brake: number, throttle: number): Pedal {
  if (brake > 0.05) return "brake";
  if (throttle > 0.95) return "full";
  return throttle > 0.05 ? "partial" : "coast";
}

function placesAt({ target, driven }: CoachTrack, drive: Drive, seconds: number): CarPlaces {
  const targetDistance = distanceAtTime(drive.target, seconds);
  const yourDistance = drive.you && distanceAtTime(drive.you, seconds);
  return {
    target: samplePath(target, targetDistance),
    you: driven && yourDistance !== null ? samplePath(driven, yourDistance) : null,
    distance: yourDistance ?? targetDistance,
  };
}

const yourReading = ({ speedMps, brake, throttle }: DrivenPath, at: PathSample): CarReading =>
  ({ speedMps: valueAt(speedMps, at), pedal: yourPedal(valueAt(brake, at), valueAt(throttle, at)) });

const targetReading = ({ speedMps, phase }: CoachTrack["target"], at: PathSample): CarReading =>
  ({ speedMps: valueAt(speedMps, at), pedal: TARGET_PEDAL[phase[at.index]!] });

const prefersStillness = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The 3D coaching scene. One renderer lives as long as the canvas; corners, cameras and lap data change inside it.
 * It draws on request, and frame by frame only while the cars or the camera move.
 */
export class CoachingScene {
  onDraw: (() => void) | undefined;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(42, 1, 1, 6000);
  private readonly controls: OrbitControls;
  private readonly road = new THREE.Group();
  private readonly nearLines = new THREE.Group();
  private readonly farLines = new THREE.Group();
  private readonly marks = new THREE.Group();
  private readonly fog = new THREE.Fog(BACKDROP, 260, 900);
  private readonly sky = venueSky(new THREE.Color(BACKDROP));
  private readonly you = new CoachingCar({ color: "var(--app-accent)", opacity: 1 });
  private readonly target = new CoachingCar({ color: "var(--app-text)", opacity: 0.5 });
  private readonly observer: ResizeObserver;
  private readonly listeners = new Set<() => void>();
  private gates: { gate: THREE.Object3D; distance: number }[] = [];
  private renderer: WebGPURenderer | undefined;
  private scenery: CoachingScenery | undefined;
  private view: CoachingView | undefined;
  private drive: Drive | undefined;
  private move: CameraMove | undefined;
  private elapsed = 0;
  private yourDistance = -Infinity;
  private lastFrame = 0;
  private frame = 0;
  private ready = false;
  private disposed = false;
  private state: PlaybackSnapshot = { camera: "corner", playing: false, progress: 0, you: null, target: null };

  private readonly canvas: HTMLCanvasElement;
  private readonly readInsets: () => Insets;
  private readonly onUnavailable: () => void;

  constructor(canvas: HTMLCanvasElement, readInsets: () => Insets, onUnavailable: () => void) {
    this.canvas = canvas;
    this.readInsets = readInsets;
    this.onUnavailable = onUnavailable;
    this.scene.background = new THREE.Color(BACKDROP);
    this.scene.fog = this.fog;
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(300, 500, 200);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x6b6b5a, 2), sun, this.road, this.nearLines, this.farLines, this.marks, this.you.root, this.target.root);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = false;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.04;
    this.controls.minDistance = 8;
    this.controls.addEventListener("change", this.invalidate);
    this.controls.addEventListener("start", this.stopMove);
    canvas.addEventListener("webglcontextlost", this.fail);
    this.observer = new ResizeObserver(this.resize);
    this.observer.observe(canvas);
    void this.start();
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  readonly snapshot = () => this.state;

  readonly invalidate = () => {
    if (this.ready && !this.disposed && !this.frame) this.frame = requestAnimationFrame(this.draw);
  };

  loadCars(gameId: GameId, carId: string | undefined): void {
    void this.you.load(gameId, carId).then(this.invalidate);
    void this.target.load(gameId, carId).then(this.invalidate);
  }

  /** Loads the installed game's track around the scene. Returns the function that removes it again. */
  openScenery(source: VenueSource, request: VenueRequest, drivenLine: { x: number; z: number }[]): () => void {
    const scenery = new CoachingScenery(source, {
      request, drivenLine, invalidate: this.invalidate,
      onRoad: (visible) => { this.showSceneryRoad(visible); },
    });
    this.scenery = scenery;
    this.scene.add(scenery.root);
    this.invalidate();
    return () => {
      scenery.dispose();
      if (this.scenery !== scenery) return;
      this.scenery = undefined;
      if (!this.disposed) this.showSceneryRoad(false);
    };
  }

  show(view: CoachingView): void {
    const previous = this.view;
    this.view = view;
    const newTrack = previous?.track !== view.track;
    const newCorner = previous?.corner !== view.corner;
    if (newTrack) this.rebuildTrack(view.track);
    if (newTrack || newCorner) this.prepareDrive();
    this.applyCamera();
    this.rebuildMarks();
    this.placeCars();
    if (newTrack || (newCorner && this.state.camera !== "lap")) this.aim(!previous);
    this.invalidate();
  }

  setCamera(camera: CoachingCamera): void {
    if (camera !== "lap" && !this.view?.corner) return;
    this.publish({ camera, playing: false });
    this.applyCamera();
    this.rebuildMarks();
    this.placeCars();
    this.aim(false);
    this.invalidate();
  }

  togglePlay(): void {
    if (!this.drive) return;
    if (this.state.playing) return this.publish({ playing: false });
    if (this.state.camera === "lap") this.setCamera("drive");
    if (this.elapsed >= this.drive.seconds) this.elapsed = 0;
    this.lastFrame = performance.now();
    this.publish({ playing: true });
    this.invalidate();
  }

  seek(progress: number): void {
    if (!this.drive) return;
    this.elapsed = progress * this.drive.seconds;
    this.publish({ playing: false });
    this.placeCars();
    this.invalidate();
  }

  /** Where a point `height` metres above the suggested line is on the canvas. */
  project(distance: number, height: number): { x: number; y: number; visible: boolean } {
    const { x, y, z } = samplePath(this.view!.track.target, distance);
    const screen = new THREE.Vector3(x, y + height, z).project(this.camera);
    const passed = this.state.camera === "drive" && distance - this.yourDistance < 5;
    return { x: ((screen.x + 1) / 2) * this.canvas.clientWidth, y: ((1 - screen.y) / 2) * this.canvas.clientHeight, visible: !passed && screen.z < 1 };
  }

  /** The stretch of road on screen, for labels to stay clear of. */
  roadOnScreen(): { x: number; y: number }[] {
    if (this.state.camera !== "corner" || !this.drive) return [];
    const { from, to } = this.drive.stretch;
    const points: { x: number; y: number }[] = [];
    for (let distance = from; distance <= to; distance += 4) {
      const point = this.project(distance, 0);
      if (point.visible) points.push(point);
    }
    return points;
  }

  stretchOf(corner: CornerAdvice): CornerStretch {
    return cornerStretch(corner, this.view!.track.target.length);
  }

  viewport(): SceneView {
    return { width: this.canvas.clientWidth, height: this.canvas.clientHeight, insets: this.readInsets() };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    this.canvas.removeEventListener("webglcontextlost", this.fail);
    this.controls.dispose();
    this.scenery?.dispose();
    this.you.dispose();
    this.target.dispose();
    for (const group of [this.road, this.nearLines, this.farLines, this.marks]) clearObjects(group);
    this.renderer?.dispose();
    this.listeners.clear();
  }

  private async start(): Promise<void> {
    try {
      this.renderer = new WebGPURenderer({ canvas: this.canvas, antialias: true });
      this.renderer.onDeviceLost = this.fail;
      await this.renderer.init();
    } catch {
      this.fail();
      return;
    }
    if (this.disposed) return;
    this.ready = true;
    this.resize();
  }

  private readonly fail = () => {
    if (!this.disposed) this.onUnavailable();
  };

  private readonly stopMove = () => { this.move = undefined; };

  private readonly resize = () => {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    if (!this.ready || !width || !height) return;
    this.renderer!.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer!.setSize(width, height, false);
    this.placeCars();
    this.aim(true);
    this.invalidate();
  };

  private readonly draw = (now: number) => {
    this.frame = 0;
    if (this.disposed) return;
    if (this.state.playing) this.advance(now);
    if (this.move) this.advanceMove(this.move, now);
    const wholeLap = this.state.camera === "lap";
    const cars = wholeLap ? [] : [this.you, this.target].filter(({ root }) => root.visible).map(({ root }) => root.position);
    this.scenery?.update(this.controls.target, this.camera, wholeLap, cars);
    this.renderer!.render(this.scene, this.camera);
    this.onDraw?.();
    if (this.state.playing || this.move) this.invalidate();
  };

  private advance(now: number): void {
    const { seconds } = this.drive!;
    this.elapsed = Math.min(seconds, this.elapsed + Math.min(0.05, Math.max(0, now - this.lastFrame) / 1000));
    this.lastFrame = now;
    if (this.elapsed >= seconds) this.publish({ playing: false });
    this.placeCars();
  }

  private advanceMove({ from, to, startedAt }: CameraMove, now: number): void {
    const share = Math.min(1, Math.max(0, now - startedAt) / CAMERA_MOVE_MS);
    const eased = 1 - (1 - share) ** 3;
    this.camera.position.lerpVectors(from.position, to.position, eased);
    this.controls.target.lerpVectors(from.target, to.target, eased);
    this.controls.update();
    if (share === 1) this.move = undefined;
  }

  private publish(change: Partial<PlaybackSnapshot>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  private rebuildTrack(track: CoachTrack): void {
    for (const group of [this.road, this.nearLines, this.farLines]) clearObjects(group);
    if (track.edges) this.road.add(createRoad(track.edges));
    const extent = new THREE.Box3().setFromPoints(track.target.points.map(({ x, y, z }) => new THREE.Vector3(x, y, z))).getSize(new THREE.Vector3()).length();
    const wide = Math.max(5, extent / 350);
    this.nearLines.add(createLines(track, { driven: 0.7, target: 0.7 }, 0.14));
    this.farLines.add(createLines(track, { driven: wide, target: wide * 0.6 }, 0.4));
    const nearStart = createStartLine(track, 8, 3, 0.1), farStart = createStartLine(track, 6, 2, 0.9);
    if (nearStart) this.nearLines.add(nearStart);
    if (farStart) this.farLines.add(farStart);
  }

  private prepareDrive(): void {
    const { track, corner } = this.view!;
    this.elapsed = 0;
    this.drive = undefined;
    if (!corner) return this.publish({ playing: false, camera: "lap" });
    this.publish({ playing: false });
    const { driven, target } = track;
    const stretch = this.stretchOf(corner);
    const timelineOf = (path: SpeedPath) => buildTimeline((distance) => valueAt(path.speedMps, samplePath(path, distance)), stretch.from, stretch.to);
    const you = driven && timelineOf(driven), ideal = timelineOf(target);
    this.drive = { stretch, you, target: ideal, seconds: Math.max(you?.time.at(-1) ?? 0, ideal.time.at(-1)!) };
  }

  private rebuildMarks(): void {
    clearObjects(this.marks);
    this.gates = [];
    const { track, corner } = this.view!;
    const { edges } = track;
    if (!edges) return;
    const road = { ...track, edges };
    if (this.state.camera === "lap") this.markHabit(road);
    else if (corner) this.markCorner(road, corner);
  }

  private addGate(road: EdgedTrack, distance: number | null, color: string, height: number, own: boolean): void {
    if (distance === null) return;
    const gate = createGate(road, distance, color, height, own);
    this.marks.add(gate);
    this.gates.push({ gate, distance });
  }

  private markHabit(road: EdgedTrack): void {
    const { corners, marked } = this.view!;
    for (const { corner, brake, throttle } of corners) {
      if (!marked.includes(corner)) continue;
      this.addGate(road, brake.target, BRAKE_COLOR, 16, false);
      this.addGate(road, throttle.target, THROTTLE_COLOR, 16, false);
    }
  }

  private markCorner(road: EdgedTrack, corner: CornerAdvice): void {
    const { apex, brake, throttle } = this.stretchOf(corner);
    for (const [point, color] of [[brake, BRAKE_COLOR], [throttle, THROTTLE_COLOR]] as const) {
      this.addGate(road, point.target, color, 6, false);
      if (point.target === null || point.yours === null || !differsFromTarget(point, road.target.length)) continue;
      this.addGate(road, point.yours, YOUR_POINT_COLOR, 3.4, true);
      this.marks.add(createZone(road, point.yours, point.target, color));
    }
    this.marks.add(createApexMark(road, apex));
  }

  private placeCars(): void {
    const { drive, view } = this;
    this.you.root.visible = this.target.root.visible = false;
    this.yourDistance = -Infinity;
    if (!drive || !view) return;
    const { target, driven } = view.track;
    const places = placesAt(view.track, drive, this.elapsed);
    if (this.state.camera !== "lap") this.showCars(places);
    if (this.state.camera === "drive") this.followCar(places, driven ?? target, drive.stretch.to);
    for (const { gate, distance } of this.gates) gate.visible = distance - this.yourDistance > 5;
    this.publish({
      progress: this.elapsed / drive.seconds,
      you: driven && places.you && yourReading(driven, places.you),
      target: targetReading(target, places.target),
    });
  }

  private showCars({ target, you }: CarPlaces): void {
    const enlarged = this.canvas.clientWidth < PHONE_PX ? 3 : 2.4;
    const scale = this.state.camera === "corner" ? enlarged : 1;
    this.target.place(target, scale);
    if (you) this.you.place(you, scale);
  }

  /** Puts the camera behind your car, or behind the target car when there is no lap to drive. */
  private followCar({ target, you, distance }: CarPlaces, path: SpeedPath, end: number): void {
    this.yourDistance = distance;
    const { x, y, z, dirX, dirZ } = you ?? target;
    const ahead = samplePath(path, Math.min(end, distance + 26));
    this.camera.position.set(x - dirX * 13, y + 4.6, z - dirZ * 13);
    this.controls.target.set((x + ahead.x) / 2, (y + ahead.y) / 2 - 0.6, (z + ahead.z) / 2);
    this.controls.update();
  }

  private showSceneryRoad(visible: boolean): void {
    this.road.visible = !visible;
    this.scene.backgroundNode = visible ? this.sky : null;
    this.applyCamera();
    this.invalidate();
  }

  private applyCamera(): void {
    const wholeLap = this.state.camera === "lap";
    this.nearLines.visible = !wholeLap;
    this.farLines.visible = wholeLap;
    this.camera.near = wholeLap ? 20 : 1;
    this.camera.far = wholeLap ? 60000 : 6000;
    // Fog hides where the plain ground ends; real scenery has a horizon of its own.
    const clear = wholeLap || this.road.visible === false;
    this.fog.near = clear ? 1e6 : 260;
    this.fog.far = clear ? 2e6 : 900;
    this.camera.updateProjectionMatrix();
  }

  /** Points the camera at what the current mode shows. */
  private aim(now: boolean): void {
    this.move = undefined;
    const viewport = this.viewport();
    if (!this.ready || !this.view || !viewport.width || !viewport.height) return;
    applyView(this.camera, viewport);
    if (this.state.camera === "drive") return;
    const to = this.shot(viewport);
    if (now || prefersStillness()) {
      this.camera.position.copy(to.position);
      this.controls.target.copy(to.target);
      this.controls.update();
      return;
    }
    this.move = { from: { position: this.camera.position.clone(), target: this.controls.target.clone() }, to, startedAt: performance.now() };
  }

  private shot(viewport: SceneView) {
    const { target } = this.view!.track;
    const margin = viewport.width < PHONE_PX ? 24 : 46;
    if (this.state.camera === "lap") {
      const step = Math.max(1, Math.floor(target.points.length / 300));
      const lap = target.points.filter((_, i) => i % step === 0).map(({ x, y, z }) => new THREE.Vector3(x, y, z));
      return fitCamera(this.camera, lap, new THREE.Vector3(0, 0.8, 0.6).normalize(), viewport, margin);
    }
    const { apex, brake, throttle } = this.drive!.stretch;
    const shown = [apex, brake.target, brake.yours, throttle.target, throttle.yours].filter((distance) => distance !== null);
    const points: THREE.Vector3[] = [];
    for (let distance = Math.min(...shown) - 6; distance <= Math.max(...shown) + 6; distance += 6) {
      const { x, y, z } = samplePath(target, distance);
      points.push(new THREE.Vector3(x, y, z));
    }
    const middle = samplePath(target, apex);
    const approach = new THREE.Vector3(middle.x - points[0]!.x, 0, middle.z - points[0]!.z).normalize();
    return fitCamera(this.camera, points, new THREE.Vector3(-approach.x * 0.8, 0.62, -approach.z * 0.8).normalize(), viewport, margin);
  }
}
