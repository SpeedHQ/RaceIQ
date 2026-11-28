import type { F1SceneGeometry } from "./f1-scene-geometry";
import { packet, evoSceneError, evoSceneHeaders, type EvoSceneResources } from "./evo-scene-resources";

type Bounds = [number, number, number, number, number, number];
const empty = (): Bounds => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
function include(a: Bounds, b: Bounds) {
  for (const i of [0, 1, 2] as const) { a[i] = Math.min(a[i], b[i]); a[i + 3] = Math.max(a[i + 3]!, b[i + 3]!); }
}
const cellSize = 64;
export function meshBounds(p: Float32Array): Bounds {
  const b = empty();
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i]!, y = p[i + 1]!, z = p[i + 2]!;
    b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.min(b[2], z);
    b[3] = Math.max(b[3], x); b[4] = Math.max(b[4], y); b[5] = Math.max(b[5], z);
  }
  if (!b.every(Number.isFinite)) throw new Error("Invalid F1 mesh bounds");
  return b;
}
const headers = { ...evoSceneHeaders, "Content-Type": "application/octet-stream" };

export type BoundedGeometry = F1SceneGeometry & { bounds: Bounds[] };

// Matte finishes distinguish surfaces without claiming to reproduce game textures.
const matte = { road: [0.11, 0.11, 0.12, 1], terrain: [0.27, 0.30, 0.26, 1], scenery: [0.46, 0.46, 0.45, 1] } as const;

export function f1SceneResources({ meshes, bounds }: BoundedGeometry): EvoSceneResources {
  const roadBounds = empty();
  const cells = new Map<string, number[]>([["base", []]]);
  const cellBounds: Record<string, Bounds> = {};
  const materials: Blob[] = [];
  const materialIds = new Map<string, number>();
  const bindings: number[] = [];
  for (const [id, mesh] of meshes.entries()) {
    const b = bounds[id]!;
    let cell = "base";
    if (mesh.kind === "road") include(roadBounds, b);
    else {
      cell = `${Math.floor((b[0] + b[3]) / (2 * cellSize))},${Math.floor((b[2] + b[5]) / (2 * cellSize))}`;
      include(cellBounds[cell] ??= empty(), b);
    }
    let ids = cells.get(cell);
    if (!ids) cells.set(cell, ids = []);
    ids.push(id);
    const tint = mesh.tint ?? matte[mesh.kind];
    const key = tint.join(",");
    let material = materialIds.get(key);
    if (material === undefined) {
      material = materials.length;
      materialIds.set(key, material);
      materials.push(packet(() => ({ tint, doubleSide: true })));
    }
    bindings.push(material);
  }
  if (!roadBounds.every(Number.isFinite)) throw new Error("F1 circuit has no driving surface");
  return {
    directory: { cellSize, cells: [...cells.keys()], cellBounds, roadBounds, placements: meshes.length, meshCount: meshes.length },
    resource(kind, id) {
      if (kind === "cell") {
        const ids = cells.get(id);
        if (ids) {
          const data = new ArrayBuffer(ids.length * 72);
          const view = new DataView(data);
          for (const [i, mesh] of ids.entries()) {
            const o = i * 72;
            view.setUint32(o, mesh, true); view.setUint32(o + 4, 1, true);
            for (const j of [0, 5, 10, 15]) view.setFloat32(o + 8 + 4 * j, 1, true);
          }
          return new Response(data, { headers });
        }
      } else if (/^(?:0|[1-9]\d*)$/.test(id)) {
        const index = Number(id);
        if (kind === "mesh") {
          const mesh = meshes[index];
          if (mesh) return new Response(packet(append => ({ positions: append(mesh.positions), indices: append(mesh.indices),
            groups: [{ material: bindings[index], start: 0, count: mesh.indices.length }] })), { headers });
        } else if (kind === "material" && materials[index]) return new Response(materials[index], { headers });
      }
      return evoSceneError(404, "F1 scene resource not found");
    },
  };
}
