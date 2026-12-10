import { loadF1SceneGeometry, type F1SceneGeometry } from "./f1-scene-geometry";
import { loadF1SceneTextures, type F1SceneTexture } from "./f1-scene-texture";
import type { SceneDecoder } from "./scene-engine/decoders";
import { packet, packetHeaders as headers, sceneError, type SceneResources } from "./scene-engine/packet";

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

export type BoundedGeometry = F1SceneGeometry & { bounds: Bounds[]; textures: ReadonlyMap<string, F1SceneTexture> };

/** Decode a circuit's geometry and the textures its materials bind. CPU-heavy: runs on a decode worker. */
export async function loadF1Scene(common: string, variant?: string): Promise<BoundedGeometry> {
  const geometry = await loadF1SceneGeometry(common, variant);
  const materials = new Set<string>(), priority = new Set<string>();
  for (const mesh of geometry.meshes) {
    for (const group of mesh.groups ?? []) {
      materials.add(group.material);
      if (mesh.kind === "road" || mesh.kind === "kerb") priority.add(group.material);
    }
  }
  const textures = await loadF1SceneTextures(common, variant, materials, priority);
  return { ...geometry, textures, bounds: geometry.meshes.map(mesh => meshBounds(mesh.positions)) };
}

export const f1CircuitDecoder: SceneDecoder<{ common: string; variant: string | undefined }, BoundedGeometry> = {
  decode: ({ common, variant }) => loadF1Scene(common, variant),
  // Move the buffers a circuit owns outright. A view into a larger buffer, such as a pooled Buffer, is copied instead.
  transfer({ meshes, textures }) {
    const buffers = new Set<ArrayBuffer>();
    const own = (array: Float32Array | Uint32Array | Uint8Array | undefined) => {
      if (array?.buffer instanceof ArrayBuffer && array.byteLength === array.buffer.byteLength) buffers.add(array.buffer);
    };
    for (const { positions, indices, uvs } of meshes) { own(positions); own(indices); own(uvs); }
    for (const { rgba } of textures.values()) own(rgba);
    return [...buffers];
  },
};

// Keep a readable surface when the installed material has no supported color map.
const matte = { road: [0.11, 0.11, 0.12, 1], kerb: [0.4, 0.4, 0.4, 1], terrain: [0.27, 0.30, 0.26, 1], scenery: [0.46, 0.46, 0.45, 1] } as const;

export function f1SceneResources({ meshes, bounds, textures }: BoundedGeometry): SceneResources {
  const roadBounds = empty();
  const cells = new Map<string, number[]>([["base", []]]);
  const cellBounds: Record<string, Bounds> = {};
  const materials: Blob[] = [];
  const materialIds = new Map<F1SceneTexture | string, number>();
  const bindings: { material: number; start: number; count: number; kerb?: true; tree?: true }[][] = [];
  const worldUvs = new Map<number, Float32Array>();
  function bind(mesh: F1SceneGeometry["meshes"][number], name?: string) {
    const texture = name ? textures.get(name) : undefined;
    const color = mesh.uvs || texture?.worldSpace ? texture : undefined;
    const tint = mesh.tint ?? matte[mesh.kind];
    const key = color ?? tint.join(",");
    let id = materialIds.get(key);
    if (id === undefined) {
      id = materials.length;
      materialIds.set(key, id);
      materials.push(packet(append => color
        ? { doubleSide: true, transparent: color.transparent, color: { width: color.width, height: color.height, repeat: color.repeat,
          channel: color.worldSpace ? 1 : undefined, bytes: append(color.rgba) } }
        : { doubleSide: true, tint }));
    }
    return id;
  }
  for (const [id, mesh] of meshes.entries()) {
    const b = bounds[id]!;
    let cell = "base";
    if (mesh.kind === "road") include(roadBounds, b);
    else if (mesh.kind !== "kerb") {
      cell = `${Math.floor((b[0] + b[3]) / (2 * cellSize))},${Math.floor((b[2] + b[5]) / (2 * cellSize))}`;
      include(cellBounds[cell] ??= empty(), b);
    }
    let ids = cells.get(cell);
    if (!ids) cells.set(cell, ids = []);
    ids.push(id);
    const groups: (typeof bindings)[number] = [];
    const { tree } = mesh;
    const kerb = mesh.kind === "kerb" || undefined;
    let end = 0;
    for (const { material, start, count } of mesh.groups ?? []) {
      if (!worldUvs.has(id) && textures.get(material)?.worldSpace) {
        // F1 ribbon shaders sample world XZ; scenery vertices already include their placement transform.
        const coords = new Float32Array(mesh.positions.length / 3 * 2);
        for (let p = 0, t = 0; p < mesh.positions.length; p += 3) {
          coords[t++] = mesh.positions[p]!;
          coords[t++] = mesh.positions[p + 2]!;
        }
        worldUvs.set(id, coords);
      }
      if (start > end) groups.push({ material: bind(mesh), start: end, count: start - end, kerb, tree });
      groups.push({ material: bind(mesh, material), start, count, kerb, tree });
      end = start + count;
    }
    if (end < mesh.indices.length) groups.push({ material: bind(mesh), start: end, count: mesh.indices.length - end, kerb, tree });
    bindings.push(groups);
  }
  if (!roadBounds.every(Number.isFinite)) throw new Error("F1 circuit has no driving surface");
  const geometry = meshes.map<{
    positions: Float32Array; uvs?: Float32Array; indices: Uint16Array | Uint32Array; indexBytes?: 2 | 4;
  }>(({ positions, uvs, indices }) => ({ positions, uvs, indices }));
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
          const mesh = geometry[index];
          if (mesh) {
            if (mesh.indexBytes === undefined) {
              // WebGL reserves 0xffff as the fixed primitive-restart index.
              if (mesh.indices.some(value => value >= 0xffff)) {
                mesh.indexBytes = 4;
              } else {
                mesh.indices = new Uint16Array(mesh.indices);
                mesh.indexBytes = 2;
              }
            }
            return new Response(packet(append => {
              const world = worldUvs.get(index);
              return { positions: append(mesh.positions), indices: append(mesh.indices), indexBytes: mesh.indexBytes,
                groups: bindings[index], uvs: mesh.uvs ? append(mesh.uvs) : undefined, uvChannels: world ? [append(world)] : undefined };
            }), { headers });
          }
        } else if (kind === "material" && materials[index]) return new Response(materials[index], { headers });
      }
      return sceneError(404, "F1 scene resource not found");
    },
  };
}
