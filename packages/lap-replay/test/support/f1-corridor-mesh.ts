import type { F1SceneMesh } from "../../server/f1-scene-geometry";

export function corridorMesh(kind: F1SceneMesh["kind"], positions: number[], indices = [0, 1, 2]): F1SceneMesh {
  return { name: kind, kind, positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}
