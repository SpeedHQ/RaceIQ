import type { F1SceneMesh, ReadF1Resource } from "./f1-scene-geometry.js";
import type { F1TrackCorridor } from "./f1-track-corridor.js";

interface Instance {
  name: string;
  binding: string | undefined;
  transform: Float32Array | undefined;
}

type SceneGeometry = Pick<F1SceneMesh, "positions" | "indices" | "uvs" | "groups">;

interface ModelGeometry extends Omit<SceneGeometry, "groups"> {
  slots: { start: number; count: number; slot: string }[];
}

interface Placement {
  instance: Instance;
  geometry: SceneGeometry;
}

const addressMask = 0x7fffffff;
const pointer = 0x80000000;
const matrixSize = 64;
const cellSize = 64;

function tag(data: Buffer, at: number, expected: string): boolean {
  return data.toString("ascii", at, at + expected.length) === expected;
}

function referenceString(data: Buffer, start: number): string | undefined {
  const end = data.indexOf(0, start);
  if (end <= start || !tag(data, start, "eaid://")) return undefined;
  return data.toString("utf8", start, end);
}

function tableString(data: Buffer, table: number, limit: number, relative: number): string | undefined {
  const start = table + relative;
  if (start >= limit || (relative && data[start - 1] !== 0)) return undefined;
  const end = data.indexOf(0, start);
  if (end > start && end < limit) return data.toString("utf8", start, end);
}

async function readMaterialBindings(name: string, read: ReadF1Resource): Promise<Map<string, string> | undefined> {
  const data = await read(name, "GfxMatBindRes").catch(() => undefined);
  if (!data || data.length < 12) return undefined;
  const count = data.readUInt32LE(0);
  const names = 12 + count * 8;
  const materials = 12 + data.readUInt32LE(8);
  if (names > materials || materials > data.length) return undefined;
  const bindings = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    const row = 12 + i * 8;
    const slot = tableString(data, names, materials, data.readUInt32LE(row));
    const material = referenceString(data, materials + data.readUInt32LE(row + 4));
    if (slot && material) bindings.set(slot, material);
  }
  return bindings;
}

// Game UI regions are not physical road paint or DRS boards.
const drsZone = "eaid://environment_package/core_assets/ui/materials/drs.material";

function bindScenery(mesh: SceneGeometry, slots: ModelGeometry["slots"], binding: Map<string, string>): SceneGeometry | null {
  const groups: NonNullable<SceneGeometry["groups"]> = [];
  let removed = 0;
  for (const { slot, start, count } of slots) {
    const material = binding.get(slot);
    if (material === drsZone) removed += count;
    else if (material) groups.push({ start: start - removed, count, material });
  }
  if (!removed) return { ...mesh, groups };
  if (removed === mesh.indices.length) return null;
  // Keep unbound ranges in mixed meshes; only marker triangles disappear.
  const indices = new Uint32Array(mesh.indices.length - removed);
  let from = 0, to = 0;
  for (const { slot, start, count } of slots) {
    if (binding.get(slot) !== drsZone) continue;
    indices.set(mesh.indices.subarray(from, start), to);
    to += start - from;
    from = start + count;
  }
  indices.set(mesh.indices.subarray(from), to);
  return { ...mesh, indices, groups };
}

function identityMatrix(data: Buffer, offset: number): boolean {
  for (let i = 0; i < 16; i++) {
    if (data.readFloatLE(offset + 4 * i) !== Number(i % 5 === 0)) return false;
  }
  return true;
}

function readInstances(data: Buffer, models: Map<string, Instance[]>): number {
  if (data.length < 16 || !tag(data, 0, "!pkgINST")) return 1;
  const values = data.readUInt32LE(12) & addressMask;
  if (!tag(data, values, "!vca") || values + 12 > data.length) return 1;
  const valueCount = data.readUInt32LE(values + 4);
  if (!valueCount || values + 8 + 4 * valueCount > data.length) return 1;
  const strings = data.readUInt32LE(values + 8) & addressMask;
  if (!tag(data, strings, "!sbi") || strings + 8 > data.length) return 1;
  const stringStart = strings + 8;
  const stringEnd = stringStart + data.readUInt32LE(strings + 4);
  if (stringEnd > data.length) return 1;

  // INST dictionaries reference length-prefixed strings or typed tables in the value pool.
  function text(relative: number): string | undefined {
    const begin = stringStart + relative;
    if (begin >= stringEnd) return undefined;
    const end = begin + 1 + data[begin]!;
    if (end >= stringEnd || data[end] !== 0) return undefined;
    return data.toString("utf8", begin + 1, end);
  }

  function field(reference: number | undefined, key: string): number | undefined {
    if (reference === undefined || reference < pointer) return undefined;
    const at = reference & addressMask;
    if (!tag(data, at, "!idi") || at + 8 > data.length) return undefined;
    const length = data.readUInt16LE(at + 4);
    if (at + 8 + 12 * length > data.length) return undefined;
    for (let i = 0; i < length; i++) {
      const position = at + 8 + 12 * i;
      if (text(data.readUInt32LE(position)) === key) return data.readUInt32LE(position + 4);
    }
    return undefined;
  }

  const instanceRef = field(data.readUInt32LE(8), "instances");
  if (instanceRef === undefined || instanceRef < pointer) return 1;
  const list = instanceRef & addressMask;
  if (!tag(data, list, "!ili") || list + 8 > data.length) return 1;
  const count = data.readUInt32LE(list + 4);
  if (list + 8 + 4 * count > data.length) return 1;
  let omitted = 0;
  for (let i = 0; i < count; i++) {
    const reference = data.readUInt32LE(list + 8 + 4 * i);
    const overrides = field(reference, "overrides");
    const modelFields = field(overrides, "Model");
    // Hidden render models include trigger surfaces laid directly over the asphalt.
    const visible = field(modelFields, "isVisible");
    if (visible !== undefined) {
      const tableIndex = visible >>> 24;
      const index = visible & 0xffffff;
      if (tableIndex < valueCount) {
        const table = data.readUInt32LE(values + 8 + 4 * tableIndex) & addressMask;
        const at = table + 16 + index;
        if (at < data.length && tag(data, table, "!vbibool")
          && data.readUInt32LE(table + 12) === 1 && index < data.readUInt32LE(table + 8)
          && data[at] === 0) continue;
      }
    }
    const model = field(modelFields, "model");
    if (model === undefined) continue;
    const uri = text(model);
    if (!uri?.startsWith("eaid://") || !uri.endsWith("?context=render")) {
      omitted++;
      continue;
    }
    const world = field(overrides, "WorldObject");
    const transformRef = field(world, "transform");
    let transform: Float32Array | undefined;
    if (transformRef !== undefined) {
      const tableIndex = transformRef >>> 24;
      const matrixIndex = transformRef & 0xffffff;
      const table = tableIndex < valueCount ? data.readUInt32LE(values + 8 + 4 * tableIndex) & addressMask : 0;
      const matrix = table + 16 + matrixSize * matrixIndex;
      if (!tag(data, table, "!vbimat4") || matrix + matrixSize > data.length
        || data.readUInt32LE(table + 12) !== matrixSize || matrixIndex >= data.readUInt32LE(table + 8)) {
        omitted++;
        continue;
      }
      if (!identityMatrix(data, matrix)) {
        transform = Float32Array.from({ length: 16 }, (_, j) => data.readFloatLE(matrix + 4 * j));
        if (!transform.every(Number.isFinite) || transform[3] !== 0 || transform[7] !== 0
          || transform[11] !== 0 || transform[15] !== 1) {
          omitted++;
          continue;
        }
      }
    }
    const nameRef = field(reference, "name");
    const bindingRef = field(modelFields, "mat binding");
    const binding = bindingRef === undefined ? undefined : text(bindingRef);
    const name = nameRef === undefined ? uri : text(nameRef) ?? uri;
    const key = uri.replace(/\?context=render$/, "?model");
    let instances = models.get(key);
    if (!instances) models.set(key, instances = []);
    instances.push({ name, transform, binding: binding?.startsWith("eaid://") ? binding : undefined });
  }
  return omitted;
}

function meshReferences(model: Buffer): string[] {
  if (model.length < 72) return [];
  const lods = model.readUInt32LE(0);
  const nodes = model.readUInt32LE(4);
  const nodeTable = 64 + 8 * lods;
  let offset = nodeTable + 120 * nodes;
  if (!lods || !nodes || offset >= model.length) return [];
  // Skinned and animated hierarchies are not statically positioned by this loader.
  for (let i = 0; i < nodes; i++) {
    if (!identityMatrix(model, nodeTable + 120 * i + 48)) return [];
  }
  const refs: string[] = [];
  for (let i = 0; i < lods; i++) {
    const uri = referenceString(model, offset);
    if (!uri) break;
    if (/\?lod=\d+&mesh$/.test(uri)) refs.push(uri);
    offset += Buffer.byteLength(uri) + 1;
  }
  return refs;
}

async function loadMesh(name: string, read: ReadF1Resource): Promise<ModelGeometry | undefined> {
  const mesh = await read(name, "GfxMeshRes");
  if (!mesh || mesh.length < 76) return undefined;
  const draws = mesh.readUInt32LE(0);
  const bufferCount = mesh.readUInt32LE(4);
  const indexBuffers = mesh.readUInt32LE(8);
  const references = 76 + mesh.readUInt32LE(20);
  const indexReference = 76 + mesh.readUInt32LE(24);
  const slotTable = 76 + mesh.readUInt32LE(28);
  const slotEnd = 76 + mesh.readUInt32LE(32);
  const elementCount = mesh.readUInt32LE(36);
  const elements = 76 + mesh.readUInt32LE(40);
  const elementEnd = 76 + mesh.readUInt32LE(44);
  if (!draws || !bufferCount || indexBuffers !== 1 || mesh.readUInt32LE(52) !== 88 * draws
    || 60 + 88 * draws > references || 60 + 88 * draws > mesh.length
    || indexReference >= mesh.length || elementEnd !== elements + 20 * elementCount || elementEnd > mesh.length) return undefined;
  const indexUri = referenceString(mesh, indexReference);
  const indexData = indexUri && await read(indexUri, "GfxBufferRes");
  if (!indexData || indexData.length % 2) return undefined;
  const bufferUris: string[] = [];
  for (let i = 0, offset = references; i < bufferCount; i++) {
    const uri = referenceString(mesh, offset);
    if (!uri) return undefined;
    offset += Buffer.byteLength(uri) + 1;
    if (offset > indexReference) return undefined;
    bufferUris.push(uri);
  }

  // Physical buffer descriptors select elements from the declaration table. The declared
  // stream numbers are local to each layout and can repeat across physical buffers.
  const positionStreams = new Set<number>();
  const uvWidths = new Map<number, number>();
  for (let stream = 0; stream < bufferCount; stream++) {
    const descriptor = elementEnd + 8 * stream;
    if (descriptor + 8 > mesh.length || mesh.readUInt32LE(descriptor) !== 1) continue;
    const offset = elements + 20 * mesh.readUInt32LE(descriptor + 4);
    if (offset >= elementEnd || mesh.readUInt32LE(offset + 4) !== 0 || mesh.readUInt32LE(offset + 12) !== 0) continue;
    const usage = mesh.readUInt32LE(offset + 8);
    const format = mesh.readUInt32LE(offset + 16);
    if (usage === 1 && format === 47) positionStreams.add(stream);
    // TEXCOORD0 uses half2, half4 or float4. Keep only its primary UV pair.
    if (usage === 5 && (format === 29 || format === 35 || format === 51)) {
      uvWidths.set(stream, format === 29 ? 4 : format === 35 ? 8 : 16);
    }
  }
  const buffers = new Map<number, Buffer>();
  const drawTable = Array.from({ length: draws }, (_, i) => {
    const at = 60 + 88 * i;
    return {
      at,
      topology: mesh.readUInt32LE(at + 20), width: mesh.readUInt32LE(at + 24), start: mesh.readUInt32LE(at + 28),
      count: mesh.readUInt32LE(at + 32), base: mesh.readInt32LE(at + 36), stream: mesh.readUInt32LE(at + 72),
    };
  });
  const slots: ModelGeometry["slots"] = [];
  const uvByPosition = new Map<number, number>();
  let completeUvs = true;
  let indexCount = 0;
  for (const { at, topology, width, start, count, stream } of drawTable) {
    if (!count) continue;
    if (topology !== 4 || width !== 2 || count % 3 || start + count > indexData.length / 2
      || !positionStreams.has(stream)) return undefined;
    if (!buffers.has(stream)) {
      const positions = await read(bufferUris[stream]!, "GfxBufferRes");
      if (!positions || positions.length % 12) return undefined;
      buffers.set(stream, positions);
    }
    if (slotTable > indexReference && slotEnd <= elements) {
      const slot = tableString(mesh, slotTable, slotEnd, mesh.readUInt32LE(at + 64));
      if (slot) slots.push({ start: indexCount, count, slot });
    }
    if (completeUvs) {
      const streamCount = mesh.readUInt32LE(at + 16);
      let uvStream: number | undefined;
      completeUvs = streamCount > 0 && stream + streamCount <= bufferCount;
      // A draw's stream run starts at its position buffer; up to four indices are inline.
      for (let i = 0; completeUvs && i < streamCount; i++) {
        const buffer = stream + i;
        if (i < 4 && mesh.readUInt32LE(at + 72 + 4 * i) !== buffer) completeUvs = false;
        if (!uvWidths.has(buffer)) continue;
        if (uvStream !== undefined) completeUvs = false;
        uvStream = buffer;
      }
      const previous = uvByPosition.get(stream);
      if (uvStream === undefined || (previous !== undefined && previous !== uvStream)) completeUvs = false;
      if (completeUvs) uvByPosition.set(stream, uvStream!);
    }
    indexCount += count;
  }
  if (!indexCount) return undefined;
  const indices = new Uint32Array(indexCount);
  const remap = new Map<number, Map<number, number>>();
  let written = 0;
  let vertices = 0;
  for (const { start, count, base, stream } of drawTable) {
    if (!count) continue;
    const positions = buffers.get(stream)!;
    let local = remap.get(stream);
    if (!local) remap.set(stream, local = new Map());
    for (let i = start; i < start + count; i++) {
      const vertex = indexData.readUInt16LE(2 * i) + base;
      if (vertex < 0 || vertex * 12 + 12 > positions.length) return undefined;
      let mapped = local.get(vertex);
      if (mapped === undefined) local.set(vertex, mapped = vertices++);
      indices[written++] = mapped;
    }
  }
  const positions = new Float32Array(vertices * 3);
  let uvs = completeUvs ? new Float32Array(vertices * 2) : undefined;
  for (const [stream, local] of remap) {
    const buffer = buffers.get(stream)!;
    let uvData: DataView | undefined;
    let uvStride = 0;
    if (uvs) {
      const uvStream = uvByPosition.get(stream)!;
      uvStride = uvWidths.get(uvStream)!;
      const source = await read(bufferUris[uvStream]!, "GfxBufferRes").catch(() => undefined);
      if (source && source.length / uvStride === buffer.length / 12) {
        uvData = new DataView(source.buffer, source.byteOffset, source.byteLength);
      } else uvs = undefined;
    }
    for (const [vertex, mapped] of local) {
      for (let i = 0; i < 3; i++) {
        const position = buffer.readFloatLE(vertex * 12 + 4 * i);
        if (!Number.isFinite(position)) return undefined;
        positions[mapped * 3 + i] = position;
      }
      if (uvs && uvData) {
        const at = vertex * uvStride;
        const u = uvStride === 16 ? uvData.getFloat32(at, true) : uvData.getFloat16(at, true);
        const v = uvStride === 16 ? uvData.getFloat32(at + 4, true) : uvData.getFloat16(at + 2, true);
        if (!Number.isFinite(u) || !Number.isFinite(v)) uvs = undefined;
        else {
          uvs[mapped * 2] = u;
          uvs[mapped * 2 + 1] = v;
        }
      }
    }
  }
  return { positions, indices, uvs, slots };
}

function buildBatch(name: string, placements: Placement[], tree: true | undefined): F1SceneMesh {
  const positions = new Float32Array(placements.reduce((total, placement) => total + placement.geometry.positions.length, 0));
  const indices = new Uint32Array(placements.reduce((total, placement) => total + placement.geometry.indices.length, 0));
  const uvs = placements[0]!.geometry.uvs ? new Float32Array(positions.length / 3 * 2) : undefined;
  const groups: NonNullable<SceneGeometry["groups"]> = [];
  let positionOffset = 0;
  let indexOffset = 0;
  for (const { geometry, instance } of placements) {
    const source = geometry.positions;
    const match = instance.transform;
    const vertexOffset = positionOffset / 3;
    let mirror = false;
    if (!match) positions.set(source, positionOffset);
    else {
      const xx = match[0]!, xy = match[1]!, xz = match[2]!;
      const yx = match[4]!, yy = match[5]!, yz = match[6]!;
      const zx = match[8]!, zy = match[9]!, zz = match[10]!;
      const tx = match[12]!, ty = match[13]!, tz = match[14]!;
      mirror = xx * (yy * zz - yz * zy) - xy * (yx * zz - yz * zx) + xz * (yx * zy - yy * zx) < 0;
      for (let j = 0; j < source.length; j += 3) {
        const x = source[j]!, y = source[j + 1]!, z = source[j + 2]!;
        positions[positionOffset + j] = xx * x + yx * y + zx * z + tx;
        positions[positionOffset + j + 1] = xy * x + yy * y + zy * z + ty;
        positions[positionOffset + j + 2] = xz * x + yz * y + zz * z + tz;
      }
    }
    for (let j = 0; j < geometry.indices.length; j += 3) {
      indices[indexOffset + j] = vertexOffset + geometry.indices[j]!;
      indices[indexOffset + j + 1] = vertexOffset + geometry.indices[j + (mirror ? 2 : 1)]!;
      indices[indexOffset + j + 2] = vertexOffset + geometry.indices[j + (mirror ? 1 : 2)]!;
    }
    if (uvs) uvs.set(geometry.uvs!, vertexOffset * 2);
    if (geometry.groups) {
      for (const { start, count, material } of geometry.groups) {
        groups.push({ start: indexOffset + start, count, material });
      }
    }
    positionOffset += geometry.positions.length;
    indexOffset += geometry.indices.length;
  }
  return { name, kind: "scenery", positions, indices, uvs, groups: groups.length ? groups : undefined, tree };
}

// GfxModelRes stores the local AABB at bytes 36..59. Project its half-extents
// through each placement, including rotation, nonuniform scale and reflection.
function nearbyInstances(model: Buffer, instances: Instance[], corridor: F1TrackCorridor): Instance[] {
  if (model.length < 60) return instances;
  const x0 = model.readFloatLE(36), y0 = model.readFloatLE(40), z0 = model.readFloatLE(44);
  const x1 = model.readFloatLE(48), y1 = model.readFloatLE(52), z1 = model.readFloatLE(56);
  if (![x0, y0, z0, x1, y1, z1].every(Number.isFinite) || x1 < x0 || y1 < y0 || z1 < z0) return instances;
  const dx = (x1 - x0) / 2, dy = (y1 - y0) / 2, dz = (z1 - z0) / 2;
  const x = x0 + dx, y = y0 + dy, z = z0 + dz;
  return instances.filter(({ transform: m }) => {
    if (!m) return corridor.intersects(x0, z0, x1, z1);
    const cx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
    const cz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
    const rx = Math.abs(m[0]!) * dx + Math.abs(m[4]!) * dy + Math.abs(m[8]!) * dz;
    const rz = Math.abs(m[2]!) * dx + Math.abs(m[6]!) * dy + Math.abs(m[10]!) * dz;
    return corridor.intersects(cx - rx, cz - rz, cx + rx, cz + rz);
  });
}

export const treeModel = /speedtrees?|(?:^|[/_.])trees?(?:[_.]|$)/i;

export async function loadF1Scenery(read: ReadF1Resource, layers: ReadonlySet<string>, meshes: F1SceneMesh[], corridor: F1TrackCorridor): Promise<number> {
  const models = new Map<string, Instance[]>();
  let omitted = 0;
  for (const layer of layers) {
    const data = await read(layer, "WOInstances");
    if (data) omitted += readInstances(data, models);
  }
  const cells = new Map<string, Placement[]>();
  const bindings = new Map<string, Map<string, string> | undefined>();
  for (const [name, instances] of models) {
    const tree = treeModel.test(name) || undefined;
    const model = await read(name, "GfxModelRes");
    const nearby = model ? nearbyInstances(model, instances, corridor) : instances;
    if (!nearby.length) continue;
    const refs = model && meshReferences(model);
    let geometry: ModelGeometry | undefined;
    if (refs) {
      // Use a single authored LOD. Repeated trackside objects use their authored coarse geometry.
      if (instances.length > 10) refs.reverse();
      for (const mesh of refs) {
        geometry = await loadMesh(mesh, read);
        if (geometry) break;
      }
    }
    if (!geometry) {
      omitted += nearby.length;
      continue;
    }
    const { slots, ...unbound } = geometry;
    const variants = new Map<string, SceneGeometry | null>();
    for (const instance of nearby) {
      let bound: SceneGeometry = unbound;
      const key = instance.binding;
      if (key && slots.length) {
        let variant = variants.get(key);
        if (variant === undefined) {
          if (!bindings.has(key)) bindings.set(key, await readMaterialBindings(key, read));
          const binding = bindings.get(key);
          variant = binding ? bindScenery(unbound, slots, binding) : unbound;
          variants.set(key, variant);
        }
        if (!variant) continue;
        bound = variant;
      }
      if (!instance.transform) {
        const selected = corridor.trim({ name: instance.name, kind: "scenery", ...bound, tree });
        if (selected) meshes.push(selected);
        continue;
      }
      // Trees batch apart so the wireframe style can leave them out.
      const cellKey = `${Math.floor(instance.transform[12]! / cellSize)},${Math.floor(instance.transform[14]! / cellSize)}${bound.uvs ? "" : ":plain"}${tree ? ":tree" : ""}`;
      let cell = cells.get(cellKey);
      if (!cell) cells.set(cellKey, cell = []);
      cell.push({ instance, geometry: bound });
    }
  }
  for (const [cell, placements] of cells) {
    const selected = corridor.trim(buildBatch(`scenery:${cell}`, placements, cell.endsWith(":tree") || undefined));
    if (selected) meshes.push(selected);
  }
  return omitted;
}
