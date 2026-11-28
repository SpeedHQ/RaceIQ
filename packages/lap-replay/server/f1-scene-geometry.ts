import { openF1Erp, type F1ErpArchive, type F1ErpResource } from "./f1-erp.js";
import { loadF1Scenery } from "./f1-scene-scenery.js";

export interface F1SceneMesh {
  name: string;
  positions: Float32Array;
  indices: Uint32Array;
  kind: "road" | "terrain" | "scenery";
  tint?: [number, number, number, number];
}

export interface F1SceneGeometry {
  meshes: readonly F1SceneMesh[];
  omittedScenery: number;
}

export type ReadF1Resource = (name: string, type: string) => Promise<Buffer | undefined>;

interface Draw {
  stream: number;
  start: number;
  count: number;
  base: number;
}

// Authored surface material names shared by the installed circuits. Pit, runoff, and physics-only surfaces stay terrain.
const trackSurface = /^(?:(?:[a-z0-9]+|zan_bm)_)?(?:track|ontrack)_(?:[a-d](?:_\d+)?(?:_main)?|\d+_main|main_\d+|alt|on_[a-d]_\d+|surface(?:_resurface)?(?:_[a-d])?)\.material$/;

function terrainMesh(name: string, kind: "road" | "terrain", draws: Draw[], streams: ReadonlyMap<number, Buffer>, indexData: Buffer): F1SceneMesh {
  const indices = new Uint32Array(draws.reduce((size, draw) => size + draw.count, 0));
  const remap = new Map<number, Map<number, number>>();
  let corner = 0;
  let vertexCount = 0;
  for (const { stream, start, count, base } of draws) {
    const vertices = streams.get(stream)!;
    let local = remap.get(stream);
    if (!local) remap.set(stream, local = new Map());
    for (let index = start; index < start + count; index++) {
      const vertex = base + indexData.readUInt16LE(index * 2);
      if (vertex * 12 + 12 > vertices.length) throw new Error(`F1 terrain index outside vertex stream: ${name}`);
      let mapped = local.get(vertex);
      if (mapped === undefined) local.set(vertex, mapped = vertexCount++);
      indices[corner++] = mapped;
    }
  }
  const positions = new Float32Array(vertexCount * 3);
  for (const [stream, local] of remap) {
    const source = streams.get(stream)!;
    for (const [vertex, mapped] of local) {
      for (let axis = 0; axis < 3; axis++) {
        const coordinate = source.readFloatLE(12 * vertex + 4 * axis);
        if (!Number.isFinite(coordinate)) throw new Error(`Invalid F1 terrain position: ${name}`);
        positions[3 * mapped + axis] = coordinate;
      }
    }
  }
  return { name, kind, positions, indices };
}

export async function decodeF1Terrain(name: string, read: ReadF1Resource): Promise<F1SceneMesh[]> {
  const metadata = await read(name, "TerrainRes");
  if (!metadata || metadata.length < 16) throw new Error(`Missing F1 terrain metadata: ${name}`);
  const tiles = metadata.readUInt32LE(0);
  const materials = metadata.readUInt32LE(4);
  const draws = metadata.readUInt32LE(8);
  const buffers = metadata.readUInt32LE(12);
  const tileTable = 16 + 48 * tiles;
  const drawTable = tileTable + 16 * tiles;
  const drawMaterials = drawTable + 16 * draws;
  const bindings = drawMaterials + 4 * draws;
  const strides = bindings + 32 * materials;
  const references = strides + 4 * buffers + 8 * tiles;
  const strings = references + 4 * (1 + buffers + materials);
  if (!tiles || !materials || !draws || !buffers || strings >= metadata.length) {
    throw new Error(`Unsupported F1 terrain tables: ${name}`);
  }
  const reference = (index: number): string => {
    const start = strings + metadata.readUInt32LE(references + 4 * index);
    const end = metadata.indexOf(0, start);
    if (end <= start || !metadata.toString("ascii", start, start + 7).startsWith("eaid://")) {
      throw new Error(`Invalid F1 terrain resource reference: ${name}`);
    }
    return metadata.toString("utf8", start, end);
  };
  const indexData = await read(reference(0), "GfxBufferRes");
  if (!indexData || indexData.length % 2) throw new Error(`Missing F1 terrain index buffer: ${name}`);
  const roadMaterials = Array.from({ length: materials }, (_, material) => {
    const uri = reference(1 + buffers + material);
    return trackSurface.test(uri.slice(uri.lastIndexOf("/") + 1));
  });
  const streams = new Map<number, Buffer>();
  const road: Draw[] = [];
  // Group smaller authored tiles into spatial batches without changing their vertices or triangles.
  const batches = new Map<string, Draw[]>();
  for (let tile = 0; tile < tiles; tile++) {
    const tileOffset = tileTable + 16 * tile;
    const length = metadata.readUInt32LE(tileOffset);
    const first = metadata.readUInt32LE(tileOffset + 4);
    const firstMaterial = metadata.readUInt32LE(tileOffset + 8);
    if (first + length > draws || firstMaterial + length > draws) throw new Error(`Invalid F1 terrain tile: ${name}`);
    const bounds = 16 + 48 * tile;
    const cell = `${Math.floor(metadata.readFloatLE(bounds) / 256)},${Math.floor(metadata.readFloatLE(bounds + 8) / 256)}`;
    let terrain = batches.get(cell);
    for (let j = 0; j < length; j++) {
      const drawOffset = drawTable + 16 * (first + j);
      const start = metadata.readUInt32LE(drawOffset);
      const count = metadata.readUInt32LE(drawOffset + 4);
      const base = metadata.readUInt32LE(drawOffset + 8);
      const material = metadata.readUInt32LE(drawMaterials + 4 * (firstMaterial + j));
      if (material >= materials || count % 3 || start + count > indexData.length / 2) {
        throw new Error(`Invalid F1 terrain triangle range: ${name}`);
      }
      if (!count) continue;
      const stream = metadata.readUInt32LE(bindings + 32 * material);
      if (stream >= buffers || metadata.readUInt32LE(strides + 4 * stream) !== 12) {
        throw new Error(`Unsupported F1 terrain position stream: ${name}`);
      }
      if (!streams.has(stream)) {
        const payload = await read(reference(1 + stream), "GfxBufferRes");
        if (!payload || payload.length % 12) throw new Error(`Missing F1 terrain position buffer: ${name}`);
        streams.set(stream, payload);
      }
      const draw: Draw = { stream, start, count, base };
      if (roadMaterials[material]) road.push(draw);
      else {
        if (!terrain) batches.set(cell, terrain = []);
        terrain.push(draw);
      }
    }
  }
  const meshes = Array.from(batches, ([cell, range]) => terrainMesh(`${name}:${cell}`, "terrain", range, streams, indexData));
  if (road.length) meshes.push(terrainMesh(name, "road", road, streams, indexData));
  return meshes;
}

/** Decode installed EGO world meshes, preserving the ERP coordinate system. */
export async function loadF1SceneGeometry(commonErpPath: string, variantErpPath?: string): Promise<F1SceneGeometry> {
  const common = await openF1Erp(commonErpPath);
  let variant: F1ErpArchive | undefined;
  try {
    if (variantErpPath) variant = await openF1Erp(variantErpPath);
    const read: ReadF1Resource = async (name, type) => {
      let archive = variant;
      let resource: F1ErpResource | undefined = archive?.getResource(name);
      if (resource?.type !== type) {
        archive = common;
        resource = common.getResource(name);
      }
      if (!archive || resource?.type !== type) return undefined;
      // Track WEP buffers have one payload; two-fragment shared buffers put the data second.
      const index = type === "GfxBufferRes" && resource.fragments.length === 2 ? 1 : 0;
      return archive.readFragment(resource, index);
    };
    const terrain = new Set<string>();
    const instanceLayers = new Set<string>();
    for (const archive of [common, variant]) {
      if (!archive) continue;
      for (const resource of archive.resources) {
        if (resource.type === "TerrainRes") terrain.add(resource.name);
        if (resource.type === "WOInstances") instanceLayers.add(resource.name);
      }
    }
    const meshes: F1SceneMesh[] = [];
    for (const name of terrain) meshes.push(...await decodeF1Terrain(name, read));
    if (!meshes.some(mesh => mesh.kind === "road")) throw new Error("F1 scene has no supported authored racing surface");
    const omittedScenery = await loadF1Scenery(read, instanceLayers, meshes);
    return { meshes, omittedScenery };
  } finally {
    try {
      await variant?.close();
    } finally {
      await common.close();
    }
  }
}
