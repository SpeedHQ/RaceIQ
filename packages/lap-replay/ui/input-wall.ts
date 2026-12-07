import * as THREE from "three/webgpu";

/** A driving-line point raised `y - baseY` above the road by its input amplitude. */
export type InputWallPoint = { readonly x: number; readonly y: number; readonly z: number; readonly baseY: number; readonly color: THREE.ColorRepresentation };

/** Opacity at the lifted edge; the wall fades to {@link BASE_ALPHA} at the road so the top line reads as a light-cycle trail. */
const TOP_ALPHA = 0.5;
const BASE_ALPHA = 0.04;

export type InputWall = {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  capacity: number;
  positions: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
};

/** Translucent vertical curtain between the road and the input-lifted driving line. */
export function createInputWall(): InputWall {
  const material = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
  // Bounds follow the lift every frame; the overlay window clips instead.
  mesh.frustumCulled = false;
  // Paint under the driving line, above the track backbone.
  mesh.renderOrder = -0.5;
  return { mesh, capacity: 0, positions: new Float32Array(), colors: new Float32Array(), indices: new Uint32Array() };
}

function ensureCapacity(wall: InputWall, points: number): void {
  if (points <= wall.capacity) return;
  const capacity = Math.max(points, Math.ceil(wall.capacity * 1.5), 64);
  wall.capacity = capacity;
  wall.positions = new Float32Array(capacity * 2 * 3);
  wall.colors = new Float32Array(capacity * 2 * 4);
  wall.indices = new Uint32Array(capacity * 6);
  const geometry = wall.mesh.geometry;
  geometry.setAttribute("position", new THREE.BufferAttribute(wall.positions, 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute("color", new THREE.BufferAttribute(wall.colors, 4).setUsage(THREE.DynamicDrawUsage));
  geometry.setIndex(new THREE.BufferAttribute(wall.indices, 1).setUsage(THREE.DynamicDrawUsage));
}

const scratchColor = new THREE.Color();
/** Rewrites the curtain for `runs`; quads join consecutive points within a run only. */
export function updateInputWall(wall: InputWall, runs: readonly (readonly InputWallPoint[])[]): void {
  let total = 0;
  for (const run of runs) if (run.length > 1) total += run.length;
  ensureCapacity(wall, total);
  let vertex = 0, indexCount = 0;
  for (const run of runs) {
    if (run.length < 2) continue;
    for (let i = 0; i < run.length; i++) {
      const point = run[i]!, top = vertex * 3, topColor = vertex * 4;
      scratchColor.set(point.color);
      wall.positions[top] = point.x; wall.positions[top + 1] = point.y; wall.positions[top + 2] = point.z;
      wall.positions[top + 3] = point.x; wall.positions[top + 4] = point.baseY; wall.positions[top + 5] = point.z;
      wall.colors[topColor] = scratchColor.r; wall.colors[topColor + 1] = scratchColor.g; wall.colors[topColor + 2] = scratchColor.b; wall.colors[topColor + 3] = TOP_ALPHA;
      wall.colors[topColor + 4] = scratchColor.r; wall.colors[topColor + 5] = scratchColor.g; wall.colors[topColor + 6] = scratchColor.b; wall.colors[topColor + 7] = BASE_ALPHA;
      if (i < run.length - 1) {
        wall.indices[indexCount] = vertex; wall.indices[indexCount + 1] = vertex + 1; wall.indices[indexCount + 2] = vertex + 2;
        wall.indices[indexCount + 3] = vertex + 1; wall.indices[indexCount + 4] = vertex + 3; wall.indices[indexCount + 5] = vertex + 2;
        indexCount += 6;
      }
      vertex += 2;
    }
  }
  const geometry = wall.mesh.geometry;
  if (total) {
    geometry.getAttribute("position").needsUpdate = true;
    geometry.getAttribute("color").needsUpdate = true;
    geometry.index!.needsUpdate = true;
  }
  geometry.setDrawRange(0, indexCount);
  wall.mesh.visible = indexCount > 0;
}

export function disposeInputWall(wall: InputWall): void {
  wall.mesh.removeFromParent();
  wall.mesh.geometry.dispose();
  wall.mesh.material.dispose();
}
