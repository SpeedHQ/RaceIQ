import * as THREE from "three/webgpu";
import { suspensionColor, threeColor, THREE_COLORS } from "../wireframe-utils";
import { createRibbonPool, disposeRibbonPool, updateRibbonPool, type RibbonPool } from "./LineResources";

export type SuspensionSpringResource = { spring: RibbonPool; rod: RibbonPool };
export function createSuspensionSpringResource(scene: THREE.Scene): SuspensionSpringResource {
  const spring = createRibbonPool({ depthTest: false }), rod = createRibbonPool({ depthTest: false });
  spring.group.renderOrder = 10; rod.group.renderOrder = 10; scene.add(spring.group, rod.group);
  return { spring, rod };
}
const scratchAxis = new THREE.Vector3(), scratchU = new THREE.Vector3(), scratchV = new THREE.Vector3();
const AXIS_Z = new THREE.Vector3(0, 0, 1), AXIS_X = new THREE.Vector3(1, 0, 0);
/** Coil and rod follow the wheel-to-body axis, so a rotated car carries its springs with it. */
export function updateSuspensionSpringResource(resource: SuspensionSpringResource, camera: THREE.PerspectiveCamera, bodyPos: [number, number, number], wheelPos: [number, number, number], suspTravel: number, suspThresholds: readonly number[], viewportHeight: number): void {
  const pts = [];
  const tint = threeColor(suspensionColor(suspTravel, suspThresholds));
  const coils = 6, segments = coils * 12, radius = 0.032;
  const axis = scratchAxis.set(bodyPos[0] - wheelPos[0], bodyPos[1] - wheelPos[1], bodyPos[2] - wheelPos[2]);
  const length = axis.length();
  if (length > 1e-6) axis.divideScalar(length); else axis.set(0, 1, 0);
  const u = scratchU.crossVectors(axis, Math.abs(axis.z) > 0.9 ? AXIS_X : AXIS_Z).normalize();
  const v = scratchV.crossVectors(u, axis);
  for (let i = 0; i <= segments; i++) {
    const t = i / segments, angle = t * coils * Math.PI * 2, along = t * length;
    const c = Math.cos(angle) * radius, s = Math.sin(angle) * radius;
    pts.push({ x: wheelPos[0] + axis.x * along + u.x * c + v.x * s, y: wheelPos[1] + axis.y * along + u.y * c + v.y * s, z: wheelPos[2] + axis.z * along + u.z * c + v.z * s, color: tint, alpha: 1 });
  }
  updateRibbonPool(resource.spring, camera, [pts], 4, viewportHeight);
  updateRibbonPool(resource.rod, camera, [[
    { x: bodyPos[0] + axis.x * 0.05, y: bodyPos[1] + axis.y * 0.05, z: bodyPos[2] + axis.z * 0.05, color: THREE_COLORS.appTextDim },
    { x: wheelPos[0] - axis.x * 0.05, y: wheelPos[1] - axis.y * 0.05, z: wheelPos[2] - axis.z * 0.05, color: THREE_COLORS.appTextDim },
  ]], 1, viewportHeight);
}
export function disposeSuspensionSpringResource(resource: SuspensionSpringResource): void { disposeRibbonPool(resource.spring); disposeRibbonPool(resource.rod); resource.spring.group.removeFromParent(); resource.rod.group.removeFromParent(); }
