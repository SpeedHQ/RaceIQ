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
  const surfaces = new Map<number, { uri: string; kind: TerrainKind } | null>();
  const streams = new Map<number, Buffer>();
  const uvStreams = new Map<number, TerrainUvStream>();
  const stride = (stream: number) => stream < buffers ? metadata.readUInt32LE(strides + 4 * stream) : 0;
  // Spatially batch smaller terrain tiles, keeping draws without UVs out of textured batches.
  const batches = { road: new Map<string, Draw[]>(), kerb: new Map<string, Draw[]>(), terrain: new Map<string, Draw[]>() };
  for (let tile = 0; tile < tiles; tile++) {
    const tileOffset = tileTable + 16 * tile;
    const length = metadata.readUInt32LE(tileOffset);
    const first = metadata.readUInt32LE(tileOffset + 4);
    const firstMaterial = metadata.readUInt32LE(tileOffset + 8);
    if (first + length > draws || firstMaterial + length > draws) throw new Error(`Invalid F1 terrain tile: ${name}`);
    const bounds = 16 + 48 * tile;
    const cell = `${Math.floor(metadata.readFloatLE(bounds) / 256)},${Math.floor(metadata.readFloatLE(bounds + 8) / 256)}`;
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
      let surface = surfaces.get(material);
      if (surface === undefined) {
        const uri = reference(1 + buffers + material);
        const shader = terrainShader(await read(uri, "GfxMaterialRes"));
        const filename = uri.slice(uri.lastIndexOf("/") + 1);
        const isKerb = shader === "eaid://shader_package/track/ts_rumble.nefx2"
          || (localKerbShaders[shader] === true && kerbSurface.test(filename));
        // These decals need layered blending; drawing them opaque hides the underlying road.
        surface = unsupportedTerrainOverlays[shader] === true ? null : {
          uri,
          kind: trackSurface.test(filename) ? "road" : isKerb ? "kerb" : "terrain",
        };
        surfaces.set(material, surface);
      }
      if (!surface) continue;
      const binding = bindings + 32 * material;
      const stream = metadata.readUInt32LE(binding);
      if (stride(stream) !== 12) throw new Error(`Unsupported F1 terrain position stream: ${name}`);
      let positions = streams.get(stream);
      if (!positions) {
        positions = await read(reference(1 + stream), "GfxBufferRes");
        if (!positions || positions.length % 12) throw new Error(`Missing F1 terrain position buffer: ${name}`);
        streams.set(stream, positions);
      }
      // Terrain UV0 is the first pair of float4 in slot 4, or half4 in slot 3 on packed layouts.
      const floatStream = metadata.readUInt32LE(binding + 16);
      const halfStream = metadata.readUInt32LE(binding + 12);
      const uvStride = stride(floatStream) === 16 ? 16 : stride(halfStream) === 8 ? 8 : 0;
      const uvIndex = uvStride === 16 ? floatStream : halfStream;
      let uv: TerrainUvStream | undefined;
      if (uvStride) {
        uv = uvStreams.get(uvIndex);
        if (!uv) {
          const payload = await read(reference(1 + uvIndex), "GfxBufferRes");
          if (!payload || payload.length % uvStride) throw new Error(`Missing F1 terrain UV buffer: ${name}`);
          uv = { index: uvIndex, view: new DataView(payload.buffer, payload.byteOffset, payload.byteLength), stride: uvStride };
          uvStreams.set(uvIndex, uv);
        }
        if (uv.view.byteLength / uvStride !== positions.length / 12) throw new Error(`F1 terrain UV count mismatch: ${name}`);
      }
      const { uri, kind } = surface;
      const meshName = `${name}${kind === "terrain" ? `:${cell}` : kind === "kerb" ? ":kerb" : ""}${uv ? "" : ":no-uv"}`;
      const batch = batches[kind];
      let range = batch.get(meshName);
      if (!range) batch.set(meshName, range = []);
      range.push({ stream, uv, material: uri, start, count, base });
    }
  }
  const meshes: F1SceneMesh[] = [];
  for (const kind of ["terrain", "road", "kerb"] as const) {
    for (const [meshName, range] of batches[kind]) meshes.push(terrainMesh(meshName, kind, range, streams, buffers, indexData));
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
