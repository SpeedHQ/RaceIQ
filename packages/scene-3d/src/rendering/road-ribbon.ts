import * as THREE from "three";

/** Surface between two road edges; `positions` holds one left and one right `x, y, z` point per step along the road. */
export function roadRibbonGeometry(positions: Float32Array): THREE.BufferGeometry {
  const count = positions.length / 6;
  const indices: number[] = [];
  for (let i = 0; i + 1 < count; i++) indices.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
  const surface = new THREE.BufferGeometry();
  surface.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  surface.setIndex(indices);
  surface.computeVertexNormals();
  return surface;
}
