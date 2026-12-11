import { resolveWheelStates } from "@raceiq/analysis-core/racing/analysis/metric-values";
import { getGame } from "@raceiq/shared/games/registry"
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities"
import * as THREE from "three/webgpu";
import { semanticNumber, type SemanticAnalysisFrame } from "../semantic-frame";
import type { CarModelEnrichment } from "../model-types";
import { getWheelOffsets, resolveTrailLateralUtilization, trailColorFromState } from "../wireframe-utils";
import type { GameId } from "@raceiq/shared/games/ids";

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

/** `contactDrop`: road depth below the recorded position, in metres, when there is no contact model. */
export function updateTireTrailResource(resource: TireTrailResource, telemetry: SemanticAnalysisFrame[], cursorIdx: number, gameId: GameId, contactModel?: CarModelEnrichment, contactDrop = CONTACT_DROP_M): void {
  const mesh = resource.mesh, frame = telemetry[cursorIdx];
  if (!frame) { mesh.count = 0; return; }
  const analysis = resolveAnalysisTelemetry(getGame(gameId));
  const trailLength = gameId === "acc" ? TRAIL_LENGTH_M_ACC : TRAIL_LENGTH_M_DEFAULT;
  let start = cursorIdx, distance = 0, lastLength = 0;
  while (start > 0 && cursorIdx - start < MAX_TRAIL_SAMPLES) {
    const a = telemetry[start], b = telemetry[start - 1];
    lastLength = Math.hypot((semanticNumber(a, "motion.position-x") ?? 0) - (semanticNumber(b, "motion.position-x") ?? 0), (semanticNumber(a, "motion.position-z") ?? 0) - (semanticNumber(b, "motion.position-z") ?? 0));
    distance += lastLength; start--; if (distance >= trailLength) break;
  }
  if (cursorIdx - start < 2) { mesh.count = 0; return; }
  const fraction = distance > trailLength && lastLength > 1e-6 ? (distance - trailLength) / lastLength : 0;
  const cx = semanticNumber(frame, "motion.position-x") ?? 0, cz = semanticNumber(frame, "motion.position-z") ?? 0;
  const cy = semanticNumber(frame, "motion.position-y");
  const s = Math.sin(semanticNumber(frame, "motion.yaw") ?? 0), c = Math.cos(semanticNumber(frame, "motion.yaw") ?? 0);
  const contacts = contactModel && (resource.contactPoints ??= [new THREE.Vector3(), new THREE.Vector3()]);
  let instance = 0;
  for (let wheel = 0; wheel < 4 && instance < MAX_TRAIL_INSTANCES; wheel++) {
    const off = resource.offsets[wheel];
    const radius = contactModel && ((wheel < 2 ? contactModel.frontTireRadius : contactModel.rearTireRadius) ?? contactModel.tireRadius);
    const center = contactModel?.wheelCenters?.[wheel];
    for (let i = start; i < cursorIdx && instance < MAX_TRAIL_INSTANCES; i++) {
      const a = telemetry[i], b = telemetry[i + 1];
      let x0: number, y0: number, z0: number, x1: number, y1: number, z1: number;
      if (contacts && radius !== undefined) {
        const [from, to] = contacts;
        wheelContact(from, resource.dummy.rotation, a, off, center, radius, cx, cy ?? 0, cz);
        wheelContact(to, resource.dummy.rotation, b, off, center, radius, cx, cy ?? 0, cz);
        if (i === start && fraction > 0) from.lerp(to, fraction);
        x0 = from.x; y0 = from.y; z0 = from.z;
        x1 = to.x; y1 = to.y; z1 = to.z;
      } else {
        const ax = semanticNumber(a, "motion.position-x") ?? 0, az = semanticNumber(a, "motion.position-z") ?? 0;
        const bx = semanticNumber(b, "motion.position-x") ?? 0, bz = semanticNumber(b, "motion.position-z") ?? 0;
        const blend = i === start ? fraction : 0;
        const dx = ax + (bx - ax) * blend - cx, dz = az + (bz - az) * blend - cz;
        x0 = dx * s + dz * c + off[0]; z0 = dx * c - dz * s + off[1];
        x1 = (bx - cx) * s + (bz - cz) * c + off[0]; z1 = (bx - cx) * c - (bz - cz) * s + off[1];
        const ay = semanticNumber(a, "motion.position-y") ?? cy ?? 0, by = semanticNumber(b, "motion.position-y") ?? cy ?? 0;
        // The path is the car's centre; axles sit ahead of or behind it on the same slope.
        const rise = cy == null ? 0 : off[0] * (framePathGrade(a, ay, b, by) ?? 0);
        y0 = (cy == null ? 0 : ay - cy + blend * (by - ay)) - contactDrop + rise;
        y1 = (cy == null ? 0 : by - cy) - contactDrop + rise;
      }
      const dx = x1 - x0, dz = z1 - z0, length = Math.hypot(dx, dz); if (length < 0.001) continue;
      const state = resolveWheelStates(a, analysis.traction)[wheel];
      const slips = a.values["tires.tire-slip-ratio"];
      const slip = state?.slipRatio ?? (Array.isArray(slips) && typeof slips[wheel] === "number" ? slips[wheel] : 0);
      const dy = y1 - y0;
      resource.dummy.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      resource.dummy.rotation.set(-Math.atan2(dy, length), Math.atan2(dx, dz), 0, "YXZ");
      resource.dummy.scale.set(TRAIL_WIDTH_M, 0.01, Math.hypot(length, dy)); resource.dummy.updateMatrix();
      mesh.setMatrixAt(instance, resource.dummy.matrix);
      mesh.setColorAt(instance, trailColorFromState(state?.state ?? "nominal", slip, resolveTrailLateralUtilization(a, wheel))); instance++;
    }
  }
  mesh.count = instance; mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}

type FullTrailSample = Pick<SemanticAnalysisFrame, "values"> & { time: number; run: number };

/** Bake world-space wheel tracks once from recorded motion, independent of playback. */
export function createFullTireTrail(
  scene: THREE.Scene, model: CarModelEnrichment, samples: readonly FullTrailSample[],
  { gameId, origin, flipX, elevations, maximumGap, contactDrop = CONTACT_DROP_M }: {
    gameId: GameId; origin: { x: number; y: number; z: number }; flipX: boolean;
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
        const radius = (wheel < 2 ? model.frontTireRadius : model.rearTireRadius) ?? model.tireRadius;
        wheelContact(point, dummy.rotation, frame, mount, model.wheelCenters?.[wheel], radius, 0, rawY, 0);
        point.y += baseY;
      } else {
        point.set(x + s * mount[0] + c * mount[1], baseY - contactDrop + mount[0] * grade, z + c * mount[0] - s * mount[1]);
      }
      point.x = (flipX ? -point.x : point.x) - origin.x;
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
