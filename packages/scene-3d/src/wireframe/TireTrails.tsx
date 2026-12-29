import { resolveWheelStates } from "@raceiq/analysis-core/racing/analysis/metric-values";
import { getGame } from "@raceiq/shared/games/registry"
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities"
import * as THREE from "three/webgpu";
import { semanticNumber, type SemanticAnalysisFrame } from "../semantic-frame";
import type { CarModelEnrichment } from "../model-types";
import { getWheelOffsets, resolveTrailLateralUtilization, trailColorFromState } from "../wireframe-utils";
import type { GameId } from "@raceiq/shared/games/ids";
import type { AnalysisTelemetryMetric } from "@raceiq/shared/games/types";

const TRAIL_LENGTH_M_DEFAULT = 4;
const TRAIL_LENGTH_M_ACC = 2;
const MAX_TRAIL_SAMPLES = 64;
const MAX_TRAIL_INSTANCES = 256;
const TRAIL_WIDTH_M = 0.025;
export type TireTrailResource = {
  mesh: THREE.InstancedMesh; dummy: THREE.Object3D; offsets: [number, number][];
  contactPoints?: [THREE.Vector3, THREE.Vector3];
};
export function createTireTrailResource(scene: THREE.Scene, carModel: CarModelEnrichment): TireTrailResource {
  const mesh = createTrailMesh(scene, MAX_TRAIL_INSTANCES);
  return { mesh, dummy: new THREE.Object3D(), offsets: getWheelOffsets(carModel) };
}

function createTrailMesh(scene: THREE.Scene, capacity: number) {
  // Traction is a telemetry overlay; terrain must not mask it or inherit its depth.
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false });
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, capacity);
  mesh.renderOrder = 1;
  mesh.setColorAt(0, trailColorFromState("nominal", 0, 0));
  mesh.count = 0; mesh.frustumCulled = false; scene.add(mesh);
  return mesh;
}

function wheelContact(point: THREE.Vector3, rotation: THREE.Euler, sample: SemanticAnalysisFrame, mount: [number, number], center: [number, number, number] | undefined, radius: number, cx: number, cy: number, cz: number) {
  rotation.set(semanticNumber(sample, "motion.roll") ?? 0,
    (semanticNumber(sample, "motion.yaw") ?? 0) - Math.PI / 2,
    semanticNumber(sample, "motion.pitch") ?? 0, "YZX");
  point.set(center?.[0] ?? mount[0], (center?.[1] ?? 0) - radius, center?.[2] ?? mount[1]).applyEuler(rotation);
  point.x += (semanticNumber(sample, "motion.position-x") ?? cx) - cx;
  point.y += (semanticNumber(sample, "motion.position-y") ?? cy) - cy;
  point.z += (semanticNumber(sample, "motion.position-z") ?? cz) - cz;
}
/** Rise per metre travelled between two path points; level when they share a position. */
function pathGrade(earlierX: number, earlierY: number, earlierZ: number, laterX: number, laterY: number, laterZ: number): number {
  const run = Math.hypot(laterX - earlierX, laterZ - earlierZ);
  return run > 0.01 ? (laterY - earlierY) / run : 0;
}
/** Grade between two recorded frames at the given heights; null when either lacks a ground position. */
function framePathGrade(earlier: SemanticAnalysisFrame, earlierY: number, later: SemanticAnalysisFrame, laterY: number): number | null {
  const ex = semanticNumber(earlier, "motion.position-x"), ez = semanticNumber(earlier, "motion.position-z");
  const lx = semanticNumber(later, "motion.position-x"), lz = semanticNumber(later, "motion.position-z");
  return ex === null || ez === null || lx === null || lz === null ? null : pathGrade(ex, earlierY, ez, lx, laterY, lz);
}
/** Default road height below the car frame origin where no wheel geometry places the contact. */
export const CONTACT_DROP_M = 0.42;

/**
 * The part of the lap a short trail covers (its first sample, and how far into that segment it begins) and the pose
 * it is drawn around. One reused object, so a frame allocates nothing.
 */
const trailSpan = { start: 0, fraction: 0, x: 0, y: 0, z: 0, hasHeight: false, sin: 0, cos: 1 };

const planarValue = (sample: SemanticAnalysisFrame, id: "motion.position-x" | "motion.position-z") => semanticNumber(sample, id) ?? 0;

function measureTrail(telemetry: SemanticAnalysisFrame[], cursorIdx: number, trailLength: number): void {
  let start = cursorIdx, distance = 0, lastLength = 0;
  while (start > 0 && cursorIdx - start < MAX_TRAIL_SAMPLES) {
    const a = telemetry[start], b = telemetry[start - 1];
    lastLength = Math.hypot(planarValue(a, "motion.position-x") - planarValue(b, "motion.position-x"), planarValue(a, "motion.position-z") - planarValue(b, "motion.position-z"));
    distance += lastLength; start--; if (distance >= trailLength) break;
  }
  trailSpan.start = start;
  trailSpan.fraction = distance > trailLength && lastLength > 1e-6 ? (distance - trailLength) / lastLength : 0;
  const frame = telemetry[cursorIdx], y = semanticNumber(frame, "motion.position-y"), yaw = semanticNumber(frame, "motion.yaw") ?? 0;
  trailSpan.x = planarValue(frame, "motion.position-x");
  trailSpan.y = y ?? 0;
  trailSpan.z = planarValue(frame, "motion.position-z");
  trailSpan.hasHeight = y !== null;
  trailSpan.sin = Math.sin(yaw);
  trailSpan.cos = Math.cos(yaw);
}

export const wheelRadius = (model: CarModelEnrichment, wheel: number) => (wheel < 2 ? model.frontTireRadius : model.rearTireRadius) ?? model.tireRadius;

/** Places a segment at the wheel's contact with the road, tilted with the body. */
function placeContactSegment(from: THREE.Vector3, to: THREE.Vector3, rotation: THREE.Euler, a: SemanticAnalysisFrame, b: SemanticAnalysisFrame, mount: [number, number], model: CarModelEnrichment, wheel: number, blend: number): void {
  const { x, y, z } = trailSpan;
  const radius = wheelRadius(model, wheel), center = model.wheelCenters?.[wheel];
  wheelContact(from, rotation, a, mount, center, radius, x, y, z);
  wheelContact(to, rotation, b, mount, center, radius, x, y, z);
  if (blend > 0) from.lerp(to, blend);
}

/** Places a segment at the car's centre plus the wheel's mount, dropped to the road. Without a recorded height it stays level. */
function placeMountSegment(from: THREE.Vector3, to: THREE.Vector3, a: SemanticAnalysisFrame, b: SemanticAnalysisFrame, mount: [number, number], blend: number, contactDrop: number): void {
  const { x: cx, y: cy, z: cz, sin: s, cos: c } = trailSpan;
  const ax = planarValue(a, "motion.position-x"), az = planarValue(a, "motion.position-z");
  const bx = planarValue(b, "motion.position-x"), bz = planarValue(b, "motion.position-z");
  const dx = ax + (bx - ax) * blend - cx, dz = az + (bz - az) * blend - cz;
  let fromY = 0, toY = 0, rise = 0;
  if (trailSpan.hasHeight) {
    const ay = semanticNumber(a, "motion.position-y") ?? cy, by = semanticNumber(b, "motion.position-y") ?? cy;
    fromY = ay - cy + blend * (by - ay);
    toY = by - cy;
    // The path is the car's centre; axles sit ahead of or behind it on the same slope.
    rise = mount[0] * (framePathGrade(a, ay, b, by) ?? 0);
  }
  from.set(dx * s + dz * c + mount[0], fromY - contactDrop + rise, dx * c - dz * s + mount[1]);
  to.set((bx - cx) * s + (bz - cz) * c + mount[0], toY - contactDrop + rise, (bx - cx) * c - (bz - cz) * s + mount[1]);
}

/** Writes one segment into the mesh; false when it is too short to show. */
function writeTrailSegment({ mesh, dummy }: TireTrailResource, instance: number, from: THREE.Vector3, to: THREE.Vector3, sample: SemanticAnalysisFrame, wheel: number, traction: AnalysisTelemetryMetric): boolean {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z, length = Math.hypot(dx, dz);
  if (length < 0.001) return false;
  const state = resolveWheelStates(sample, traction)[wheel];
  const slips = sample.values["tires.tire-slip-ratio"];
  const slip = state?.slipRatio ?? (Array.isArray(slips) && typeof slips[wheel] === "number" ? slips[wheel] : 0);
  dummy.position.set((from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2);
  dummy.rotation.set(-Math.atan2(dy, length), Math.atan2(dx, dz), 0, "YXZ");
  dummy.scale.set(TRAIL_WIDTH_M, 0.01, Math.hypot(length, dy)); dummy.updateMatrix();
  mesh.setMatrixAt(instance, dummy.matrix);
  mesh.setColorAt(instance, trailColorFromState(state?.state ?? "nominal", slip, resolveTrailLateralUtilization(sample, wheel)));
  return true;
}

/** Adds one wheel's segments from `instance` on and returns the next free instance. */
function writeWheelTrail(resource: TireTrailResource, telemetry: SemanticAnalysisFrame[], cursorIdx: number, wheel: number, instance: number, traction: AnalysisTelemetryMetric, contactModel: CarModelEnrichment | undefined, contactDrop: number): number {
  const mount = resource.offsets[wheel];
  const [from, to] = resource.contactPoints ??= [new THREE.Vector3(), new THREE.Vector3()];
  for (let i = trailSpan.start; i < cursorIdx && instance < MAX_TRAIL_INSTANCES; i++) {
    const a = telemetry[i], b = telemetry[i + 1];
    const blend = i === trailSpan.start ? trailSpan.fraction : 0;
    if (contactModel) placeContactSegment(from, to, resource.dummy.rotation, a, b, mount, contactModel, wheel, blend);
    else placeMountSegment(from, to, a, b, mount, blend, contactDrop);
    if (writeTrailSegment(resource, instance, from, to, a, wheel, traction)) instance++;
  }
  return instance;
}

/** `contactDrop`: road depth below the recorded position, in metres, when there is no contact model. */
export function updateTireTrailResource(resource: TireTrailResource, telemetry: SemanticAnalysisFrame[], cursorIdx: number, gameId: GameId, contactModel?: CarModelEnrichment, contactDrop = CONTACT_DROP_M): void {
  const mesh = resource.mesh, frame = telemetry[cursorIdx];
  if (!frame) { mesh.count = 0; return; }
  const { traction } = resolveAnalysisTelemetry(getGame(gameId));
  measureTrail(telemetry, cursorIdx, gameId === "acc" ? TRAIL_LENGTH_M_ACC : TRAIL_LENGTH_M_DEFAULT);
  if (cursorIdx - trailSpan.start < 2) { mesh.count = 0; return; }
  let instance = 0;
  for (let wheel = 0; wheel < 4 && instance < MAX_TRAIL_INSTANCES; wheel++) {
    instance = writeWheelTrail(resource, telemetry, cursorIdx, wheel, instance, traction, contactModel, contactDrop);
  }
  mesh.count = instance; mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}

type FullTrailSample = Pick<SemanticAnalysisFrame, "values"> & { time: number; run: number };

/** Bake world-space wheel tracks once from recorded motion, independent of playback. */
export function createFullTireTrail(
  scene: THREE.Scene, model: CarModelEnrichment, samples: readonly FullTrailSample[],
  { gameId, origin, elevations, maximumGap, contactDrop = CONTACT_DROP_M }: {
    gameId: GameId; origin: { x: number; y: number; z: number };
    elevations: readonly number[] | null; maximumGap: number;
    /** Road depth below the recorded position, in metres, for games without wheel contact geometry. */
    contactDrop?: number;
  },
): TireTrailResource {
  const mesh = createTrailMesh(scene, Math.max(1, (samples.length - 1) * 4));
  const dummy = new THREE.Object3D(), offsets = getWheelOffsets(model);
  const game = getGame(gameId), { traction } = resolveAnalysisTelemetry(game);
  const evo = gameId === "ac-evo";
  if (game.replayTrailMountSign === -1) for (const offset of offsets) offset[1] = -offset[1];
  const frame: SemanticAnalysisFrame = { values: {}, states: {}, freshness: {} };
  let previous = offsets.map(() => new THREE.Vector3()), current = offsets.map(() => new THREE.Vector3());
  let previousSample: FullTrailSample | undefined, previousIndex = -1, instance = 0;
  const neighbour: SemanticAnalysisFrame = { values: {}, states: {}, freshness: {} };
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i]!;
    frame.values = sample.values;
    const x = semanticNumber(frame, "motion.position-x"), z = semanticNumber(frame, "motion.position-z"), yaw = semanticNumber(frame, "motion.yaw");
    if (x === null || z === null || yaw === null) { previousSample = undefined; continue; }
    const rawY = semanticNumber(frame, "motion.position-y") ?? 0;
    const baseY = (elevations?.[i] ?? rawY) - origin.y;
    const connected = !!previousSample && previousSample.run === sample.run && sample.time - previousSample.time <= maximumGap + 0.001;
    // Axles sit ahead of or behind the recorded centre on the same slope: rise by the local path grade.
    let grade = 0;
    const j = connected ? previousIndex : samples[i + 1]?.run === sample.run ? i + 1 : -1;
    if (!evo && j >= 0) {
      neighbour.values = samples[j]!.values;
      const y = elevations?.[i] ?? rawY, ny = elevations?.[j] ?? semanticNumber(neighbour, "motion.position-y") ?? rawY;
      grade = (j < i ? framePathGrade(neighbour, ny, frame, y) : framePathGrade(frame, y, neighbour, ny)) ?? 0;
    }
    const s = Math.sin(yaw), c = Math.cos(yaw);
    for (let wheel = 0; wheel < offsets.length; wheel++) {
      const point = current[wheel]!, mount = offsets[wheel]!;
      if (evo) {
        wheelContact(point, dummy.rotation, frame, mount, model.wheelCenters?.[wheel], wheelRadius(model, wheel), 0, rawY, 0);
        point.y += baseY;
      } else {
        point.set(x + s * mount[0] + c * mount[1], baseY - contactDrop + mount[0] * grade, z + c * mount[0] - s * mount[1]);
      }
      point.x -= origin.x;
      point.z -= origin.z;
    }
    if (connected && previousSample) {
      frame.values = previousSample.values;
      const states = resolveWheelStates(frame, traction), slips = frame.values["tires.tire-slip-ratio"];
      for (let wheel = 0; wheel < offsets.length; wheel++) {
        const a = previous[wheel]!, b = current[wheel]!;
        const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, horizontal = Math.hypot(dx, dz);
        if (horizontal < 0.001) continue;
        const state = states[wheel];
        const slip = state?.slipRatio ?? (Array.isArray(slips) && typeof slips[wheel] === "number" ? slips[wheel] : 0);
        dummy.position.copy(a).lerp(b, 0.5);
        dummy.rotation.set(-Math.atan2(dy, horizontal), Math.atan2(dx, dz), 0, "YXZ");
        dummy.scale.set(TRAIL_WIDTH_M, 0.01, Math.hypot(horizontal, dy));
        dummy.updateMatrix();
        mesh.setMatrixAt(instance, dummy.matrix);
        mesh.setColorAt(instance++, trailColorFromState(state?.state ?? "nominal", slip, resolveTrailLateralUtilization(frame, wheel)));
      }
    }
    const swap = previous; previous = current; current = swap;
    previousSample = sample;
    previousIndex = i;
  }
  mesh.count = instance;
  mesh.visible = instance > 0;
  return { mesh, dummy, offsets };
}
export function disposeTireTrailResource(resource: TireTrailResource): void { resource.mesh.removeFromParent(); resource.mesh.dispose(); resource.mesh.geometry.dispose(); (resource.mesh.material as THREE.Material).dispose(); }
