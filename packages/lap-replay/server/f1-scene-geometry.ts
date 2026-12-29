import { openF1Erp, type F1ErpArchive, type F1ErpResource } from "./f1-erp.js";
import { loadF1Scenery } from "./f1-scene-scenery.js";
import { F1TrackCorridor } from "./f1-track-corridor.js";

export interface F1SceneMesh {
  name: string;
  positions: Float32Array;
  indices: Uint32Array;
  uvs?: Float32Array;
  groups?: { start: number; count: number; material: string }[];
  kind: "road" | "kerb" | "terrain" | "scenery";
  tint?: [number, number, number, number];
  /** Trees and distant tree cards, drawn only in the textured scene style. */
  tree?: true;
}

export interface F1SceneGeometry {
  meshes: readonly F1SceneMesh[];
  omittedScenery: number;
}

export type ReadF1Resource = (name: string, type: string) => Promise<Buffer | undefined>;

interface TerrainUvStream {
  index: number;
  view: DataView;
  stride: 8 | 16;
}

interface Draw {
  stream: number;
  uv?: TerrainUvStream;
  material: string;
  start: number;
  count: number;
  base: number;
}

type TerrainKind = Exclude<F1SceneMesh["kind"], "scenery">;

const unsupportedTerrainOverlays: Record<string, true> = {
  "eaid://shader_package/terrain_shader/terrain_detritus_4x.nefx2": true,
  "eaid://shader_package/track_blend/track_blend.nefx2": true,
};

const localKerbShaders: Record<string, true> = {
  "eaid://shader_package/track_surface/track_local.nefx2": true,
  "eaid://shader_package/track_surface/track_local_night.nefx2": true,
  "eaid://shader_package/track_surface/track_local_blended_double.nefx2": true,
  "eaid://shader_package/lt/lt_ribbon.nefx2": true,
  "eaid://shader_package/lt/lt_decal.nefx2": true,
};

function terrainShader(material: Buffer | undefined): string {
  if (!material || material.length < 32) return "";
  const values = 32 + material.readUInt32LE(0) * 36;
  const start = values + material.readUInt32LE(12);
  const limit = values + material.readUInt32LE(16);
  if (start >= limit || limit > material.length) return "";
  const end = material.indexOf(0, start);
  return end > start && end < limit ? material.toString("utf8", start, end) : "";
}

// Authored surface material names shared by the installed circuits. Pit, runoff, and physics-only surfaces stay terrain.
const trackSurface = /^(?:(?:[a-z0-9]+|zan_bm)_)?(?:track|ontrack)_(?:[a-d](?:_\d+)?(?:_main)?|\d+_main|main_\d+|alt|on_[a-d]_\d+|surface(?:_resurface)?(?:_[a-d])?)\.material$/;
const kerbSurface = /(?:^|_)(?:curbs?|kerbs?|rumbles?)(?:_|\.material$)/;

function terrainMesh(name: string, kind: TerrainKind, draws: Draw[], streams: ReadonlyMap<number, Buffer>, bufferCount: number, indexData: Buffer): F1SceneMesh {
  const indices = new Uint32Array(draws.reduce((size, draw) => size + draw.count, 0));
  const groups: NonNullable<F1SceneMesh["groups"]> = [];
  const hasUvs = draws[0]?.uv !== undefined;
  const remap = new Map<number, { source: Buffer; uv?: TerrainUvStream; local: Map<number, number> }>();
  let corner = 0;
  let vertexCount = 0;
  for (const draw of draws) {
    const { stream, start, count, base, material } = draw;
    const uv = hasUvs ? draw.uv : undefined;
    // Remap shared positions separately when draws use different UV streams.
    const key = uv ? stream * bufferCount + uv.index : stream;
    let entry = remap.get(key);
    if (!entry) remap.set(key, entry = { source: streams.get(stream)!, uv, local: new Map() });
    const { source, local } = entry;
    groups.push({ start: corner, count, material });
    for (let index = start; index < start + count; index++) {
      const vertex = base + indexData.readUInt16LE(index * 2);
      if (vertex * 12 + 12 > source.length) throw new Error(`F1 terrain index outside vertex stream: ${name}`);
      let mapped = local.get(vertex);
      if (mapped === undefined) local.set(vertex, mapped = vertexCount++);
      indices[corner++] = mapped;
    }
  }
  const positions = new Float32Array(vertexCount * 3);
  const uvs = hasUvs ? new Float32Array(vertexCount * 2) : undefined;
  for (const { source, uv, local } of remap.values()) {
    for (const [vertex, mapped] of local) {
      for (let axis = 0; axis < 3; axis++) {
        const coordinate = source.readFloatLE(12 * vertex + 4 * axis);
        if (!Number.isFinite(coordinate)) throw new Error(`Invalid F1 terrain position: ${name}`);
        positions[3 * mapped + axis] = coordinate;
      }
      if (uv && uvs) {
        const offset = vertex * uv.stride;
        const u = uv.stride === 16 ? uv.view.getFloat32(offset, true) : uv.view.getFloat16(offset, true);
        const v = uv.stride === 16 ? uv.view.getFloat32(offset + 4, true) : uv.view.getFloat16(offset + 2, true);
        if (!Number.isFinite(u) || !Number.isFinite(v)) throw new Error(`Invalid F1 terrain UV: ${name}`);
        uvs[2 * mapped] = u;
        uvs[2 * mapped + 1] = v;
      }
    }
  }
  return { name, kind, positions, indices, uvs, groups };
}

function terrainKind(uri: string, shader: string): TerrainKind | undefined {
  // These decals need layered blending; drawing them opaque hides the underlying road.
  if (unsupportedTerrainOverlays[shader] === true) return undefined;
  const filename = uri.slice(uri.lastIndexOf("/") + 1);
  if (trackSurface.test(filename)) return "road";
  const isKerb = shader === "eaid://shader_package/track/ts_rumble.nefx2"
    || (localKerbShaders[shader] === true && kerbSurface.test(filename));
  return isKerb ? "kerb" : "terrain";
}

/** Entry counts and byte offsets of the tables in a terrain resource. */
interface TerrainTables {
  tiles: number;
  materials: number;
  draws: number;
  buffers: number;
  tileTable: number;
  drawTable: number;
  drawMaterials: number;
  bindings: number;
  strides: number;
  references: number;
  strings: number;
}

interface TerrainSource {
  name: string;
  read: ReadF1Resource;
  metadata: Buffer;
  tables: TerrainTables;
  streams: Map<number, Buffer>;
  uvStreams: Map<number, TerrainUvStream>;
}

interface TerrainSurface {
  uri: string;
  kind: TerrainKind;
  stream: number;
  uv?: TerrainUvStream;
}

type TerrainBatches = Record<TerrainKind, Map<string, Draw[]>>;

function terrainTables(name: string, metadata: Buffer): TerrainTables {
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
  return { tiles, materials, draws, buffers, tileTable, drawTable, drawMaterials, bindings, strides, references, strings };
}

function terrainReference({ name, metadata, tables }: TerrainSource, index: number): string {
  const start = tables.strings + metadata.readUInt32LE(tables.references + 4 * index);
  const end = metadata.indexOf(0, start);
  if (end <= start || !metadata.toString("ascii", start, start + 7).startsWith("eaid://")) {
    throw new Error(`Invalid F1 terrain resource reference: ${name}`);
  }
  return metadata.toString("utf8", start, end);
}

function streamStride({ metadata, tables }: TerrainSource, stream: number): number {
  return stream < tables.buffers ? metadata.readUInt32LE(tables.strides + 4 * stream) : 0;
}

async function readTerrainUvs(source: TerrainSource, binding: number, vertexCount: number): Promise<TerrainUvStream | undefined> {
  const { name, read, metadata, uvStreams } = source;
  // Terrain UV0 is the first pair of float4 in slot 4, or half4 in slot 3 on packed layouts.
  const floatStream = metadata.readUInt32LE(binding + 16);
  const halfStream = metadata.readUInt32LE(binding + 12);
  const isFloat = streamStride(source, floatStream) === 16;
  if (!isFloat && streamStride(source, halfStream) !== 8) return undefined;
  const index = isFloat ? floatStream : halfStream;
  const stride = isFloat ? 16 : 8;
  let uv = uvStreams.get(index);
  if (!uv) {
    const payload = await read(terrainReference(source, 1 + index), "GfxBufferRes");
    if (!payload || payload.length % stride) throw new Error(`Missing F1 terrain UV buffer: ${name}`);
    uv = { index, view: new DataView(payload.buffer, payload.byteOffset, payload.byteLength), stride };
    uvStreams.set(index, uv);
  }
  if (uv.view.byteLength / stride !== vertexCount) throw new Error(`F1 terrain UV count mismatch: ${name}`);
  return uv;
}

/** Resolves a material and the vertex streams bound to it, or null for a surface that is not drawn. */
async function readTerrainSurface(source: TerrainSource, material: number): Promise<TerrainSurface | null> {
  const { name, read, metadata, tables, streams } = source;
  const uri = terrainReference(source, 1 + tables.buffers + material);
  const kind = terrainKind(uri, terrainShader(await read(uri, "GfxMaterialRes")));
  if (!kind) return null;
  const binding = tables.bindings + 32 * material;
  const stream = metadata.readUInt32LE(binding);
  if (streamStride(source, stream) !== 12) throw new Error(`Unsupported F1 terrain position stream: ${name}`);
  let positions = streams.get(stream);
  if (!positions) {
    positions = await read(terrainReference(source, 1 + stream), "GfxBufferRes");
    if (!positions || positions.length % 12) throw new Error(`Missing F1 terrain position buffer: ${name}`);
    streams.set(stream, positions);
  }
  return { uri, kind, stream, uv: await readTerrainUvs(source, binding, positions.length / 12) };
}

function readTerrainTile({ name, metadata, tables }: TerrainSource, tile: number) {
  const offset = tables.tileTable + 16 * tile;
  const length = metadata.readUInt32LE(offset);
  const firstDraw = metadata.readUInt32LE(offset + 4);
  const firstMaterial = metadata.readUInt32LE(offset + 8);
  if (firstDraw + length > tables.draws || firstMaterial + length > tables.draws) throw new Error(`Invalid F1 terrain tile: ${name}`);
  const bounds = 16 + 48 * tile;
  const cell = `${Math.floor(metadata.readFloatLE(bounds) / 256)},${Math.floor(metadata.readFloatLE(bounds + 8) / 256)}`;
  return { length, firstDraw, firstMaterial, cell };
}

function addTerrainDraw(batches: TerrainBatches, name: string, cell: string, surface: TerrainSurface, start: number, count: number, base: number) {
  const { uri, kind, stream, uv } = surface;
  const meshName = `${name}${kind === "terrain" ? `:${cell}` : kind === "kerb" ? ":kerb" : ""}${uv ? "" : ":no-uv"}`;
  const batch = batches[kind];
  let range = batch.get(meshName);
  if (!range) batch.set(meshName, range = []);
  range.push({ stream, uv, material: uri, start, count, base });
}

function isValidDraw({ materials }: TerrainTables, material: number, start: number, count: number, indexCount: number): boolean {
  return material < materials && count % 3 === 0 && start + count <= indexCount;
}

/** Spatially batches smaller terrain tiles, keeping draws without UVs out of textured batches. */
async function batchTerrainDraws(source: TerrainSource, indexCount: number): Promise<TerrainBatches> {
  const { name, metadata, tables } = source;
  const batches: TerrainBatches = { road: new Map(), kerb: new Map(), terrain: new Map() };
  const surfaces = new Map<number, TerrainSurface | null>();
  for (let tile = 0; tile < tables.tiles; tile++) {
    const { length, firstDraw, firstMaterial, cell } = readTerrainTile(source, tile);
    for (let j = 0; j < length; j++) {
      const drawOffset = tables.drawTable + 16 * (firstDraw + j);
      const start = metadata.readUInt32LE(drawOffset);
      const count = metadata.readUInt32LE(drawOffset + 4);
      const base = metadata.readUInt32LE(drawOffset + 8);
      const material = metadata.readUInt32LE(tables.drawMaterials + 4 * (firstMaterial + j));
      if (!isValidDraw(tables, material, start, count, indexCount)) throw new Error(`Invalid F1 terrain triangle range: ${name}`);
      if (!count) continue;
      let surface = surfaces.get(material);
      if (surface === undefined) {
        surface = await readTerrainSurface(source, material);
        surfaces.set(material, surface);
      }
      if (surface) addTerrainDraw(batches, name, cell, surface, start, count, base);
    }
  }
  return batches;
}

export async function decodeF1Terrain(name: string, read: ReadF1Resource): Promise<F1SceneMesh[]> {
  const metadata = await read(name, "TerrainRes");
  if (!metadata || metadata.length < 16) throw new Error(`Missing F1 terrain metadata: ${name}`);
  const tables = terrainTables(name, metadata);
  const source: TerrainSource = { name, read, metadata, tables, streams: new Map(), uvStreams: new Map() };
  const indexData = await read(terrainReference(source, 0), "GfxBufferRes");
  if (!indexData || indexData.length % 2) throw new Error(`Missing F1 terrain index buffer: ${name}`);
  const batches = await batchTerrainDraws(source, indexData.length / 2);
  const meshes: F1SceneMesh[] = [];
  for (const kind of ["terrain", "road", "kerb"] as const) {
    for (const [meshName, range] of batches[kind]) meshes.push(terrainMesh(meshName, kind, range, source.streams, tables.buffers, indexData));
  }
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
    const corridor = new F1TrackCorridor(meshes);
    let kept = 0;
    for (const mesh of meshes) {
      const selected = mesh.kind === "terrain" ? corridor.trim(mesh) : mesh;
      if (selected) meshes[kept++] = selected;
    }
    meshes.length = kept;
    const omittedScenery = await loadF1Scenery(read, instanceLayers, meshes, corridor);
    return { meshes, omittedScenery };
  } finally {
    try {
      await variant?.close();
    } finally {
      await common.close();
    }
  }
}
