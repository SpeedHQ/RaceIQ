import * as THREE from "three";

/** Pixels at each side of the scene that panels cover. */
export interface Insets {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface SceneView {
  width: number;
  height: number;
  insets: Insets;
}

const NEAREST_M = 30;
const FARTHEST_M = 40000;
const STEP = 1.06;

/** Puts the middle of the picture in the middle of the part no panel covers. */
export function applyView(camera: THREE.PerspectiveCamera, { width, height, insets }: SceneView): void {
  camera.aspect = width / height;
  camera.setViewOffset(width, height, (insets.right - insets.left) / 2, (insets.bottom - insets.top) / 2, width, height);
}

/** Moves back along `direction` until every point is inside the uncovered part of the scene, `margin` pixels from its sides. */
export function fitCamera(camera: THREE.PerspectiveCamera, points: readonly THREE.Vector3[], direction: THREE.Vector3, { width, height, insets }: SceneView, margin: number) {
  const target = new THREE.Box3().setFromPoints([...points]).getCenter(new THREE.Vector3());
  const probe = camera.clone();
  const screen = new THREE.Vector3();
  const visible = (point: THREE.Vector3) => {
    screen.copy(point).applyMatrix4(probe.matrixWorldInverse);
    if (screen.z >= 0) return false;
    screen.applyMatrix4(probe.projectionMatrix);
    const x = ((screen.x + 1) / 2) * width, y = ((1 - screen.y) / 2) * height;
    return x > insets.left + margin && x < width - insets.right - margin && y > insets.top + margin && y < height - insets.bottom - margin;
  };
  for (let distance = NEAREST_M; distance < FARTHEST_M; distance *= STEP) {
    probe.position.copy(target).addScaledVector(direction, distance);
    probe.lookAt(target);
    probe.updateMatrixWorld(true);
    if (points.every(visible)) break;
  }
  return { position: probe.position.clone(), target };
}
