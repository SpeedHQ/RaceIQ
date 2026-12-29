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

/** Counts and byte offsets of the tables in a mesh resource. */
interface MeshTables {
  draws: number;
  bufferCount: number;
  references: number;
  indexReference: number;
  slotTable: number;
  slotEnd: number;
  elements: number;
  elementEnd: number;
}

interface MeshDraw {
  at: number;
  topology: number;
  width: number;
  start: number;
  count: number;
  base: number;
  stream: number;
}

const drawBytes = 88;

function readMeshTables(mesh: Buffer): MeshTables | undefined {
  if (mesh.length < 76) return undefined;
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
  const drawEnd = 60 + drawBytes * draws;
  if (!draws || !bufferCount || indexBuffers !== 1 || mesh.readUInt32LE(52) !== drawBytes * draws) return undefined;
  if (drawEnd > references || elementEnd !== elements + 20 * elementCount) return undefined;
  if (Math.max(drawEnd, indexReference + 1, elementEnd) > mesh.length) return undefined;
  return { draws, bufferCount, references, indexReference, slotTable, slotEnd, elements, elementEnd };
}

function readBufferUris(mesh: Buffer, { bufferCount, references, indexReference }: MeshTables): string[] | undefined {
  const uris: string[] = [];
  for (let i = 0, offset = references; i < bufferCount; i++) {
    const uri = referenceString(mesh, offset);
    if (!uri) return undefined;
    offset += Buffer.byteLength(uri) + 1;
    if (offset > indexReference) return undefined;
    uris.push(uri);
  }
  return uris;
}

// Physical buffer descriptors select elements from the declaration table. The declared
// stream numbers are local to each layout and can repeat across physical buffers.
function streamElement(mesh: Buffer, { elements, elementEnd }: MeshTables, stream: number): number | undefined {
  const descriptor = elementEnd + 8 * stream;
  if (descriptor + 8 > mesh.length || mesh.readUInt32LE(descriptor) !== 1) return undefined;
  const offset = elements + 20 * mesh.readUInt32LE(descriptor + 4);
  if (offset >= elementEnd || mesh.readUInt32LE(offset + 4) !== 0 || mesh.readUInt32LE(offset + 12) !== 0) return undefined;
  return offset;
}

// TEXCOORD0 uses half2, half4 or float4. Keep only its primary UV pair.
const uvStrides: Readonly<Record<number, number>> = { 29: 4, 35: 8, 51: 16 };

function classifyStreams(mesh: Buffer, tables: MeshTables) {
  const positionStreams = new Set<number>();
  const uvWidths = new Map<number, number>();
  for (let stream = 0; stream < tables.bufferCount; stream++) {
    const element = streamElement(mesh, tables, stream);
    if (element === undefined) continue;
    const usage = mesh.readUInt32LE(element + 8);
    const format = mesh.readUInt32LE(element + 16);
    if (usage === 1 && format === 47) positionStreams.add(stream);
    const uvStride = uvStrides[format];
    if (usage === 5 && uvStride) uvWidths.set(stream, uvStride);
  }
  return { positionStreams, uvWidths };
}

function readDraws(mesh: Buffer, { draws }: MeshTables): MeshDraw[] {
  const table: MeshDraw[] = [];
  for (let i = 0; i < draws; i++) {
    const at = 60 + drawBytes * i;
    const count = mesh.readUInt32LE(at + 32);
    if (!count) continue;
    table.push({
      at, count,
      topology: mesh.readUInt32LE(at + 20), width: mesh.readUInt32LE(at + 24), start: mesh.readUInt32LE(at + 28),
      base: mesh.readInt32LE(at + 36), stream: mesh.readUInt32LE(at + 72),
    });
  }
  return table;
}

function isTriangleList({ topology, width, start, count }: MeshDraw, indexCount: number): boolean {
  return topology === 4 && width === 2 && count % 3 === 0 && start + count <= indexCount;
}

async function readPositionBuffers(
  draws: MeshDraw[], indexCount: number, positionStreams: ReadonlySet<number>, bufferUris: string[], read: ReadF1Resource,
): Promise<Map<number, Buffer> | undefined> {
  const buffers = new Map<number, Buffer>();
  for (const draw of draws) {
    const { stream } = draw;
    if (!isTriangleList(draw, indexCount) || !positionStreams.has(stream)) return undefined;
    if (buffers.has(stream)) continue;
    const positions = await read(bufferUris[stream]!, "GfxBufferRes");
    if (!positions || positions.length % 12) return undefined;
    buffers.set(stream, positions);
  }
  return buffers;
}

function readSlots(mesh: Buffer, { slotTable, slotEnd, indexReference, elements }: MeshTables, draws: MeshDraw[]): ModelGeometry["slots"] {
  const slots: ModelGeometry["slots"] = [];
  if (slotTable <= indexReference || slotEnd > elements) return slots;
  let start = 0;
  for (const { at, count } of draws) {
    const slot = tableString(mesh, slotTable, slotEnd, mesh.readUInt32LE(at + 64));
    if (slot) slots.push({ start, count, slot });
    start += count;
  }
  return slots;
}

/** The one UV stream a draw binds; undefined when its streams are malformed or name none or several. */
function drawUvStream(mesh: Buffer, { at, stream }: MeshDraw, uvWidths: ReadonlyMap<number, number>, bufferCount: number): number | undefined {
  const streamCount = mesh.readUInt32LE(at + 16);
  if (stream + streamCount > bufferCount) return undefined;
  let uvStream: number | undefined;
  // A draw's stream run starts at its position buffer; up to four indices are inline.
  for (let i = 0; i < streamCount; i++) {
    const buffer = stream + i;
    if (i < 4 && mesh.readUInt32LE(at + 72 + 4 * i) !== buffer) return undefined;
    if (!uvWidths.has(buffer)) continue;
    if (uvStream !== undefined) return undefined;
    uvStream = buffer;
  }
  return uvStream;
}

/** The UV stream of each position stream, or undefined unless every draw has one and they agree. */
function pairUvStreams(
  mesh: Buffer, draws: MeshDraw[], uvWidths: ReadonlyMap<number, number>, bufferCount: number,
): Map<number, number> | undefined {
  const uvByPosition = new Map<number, number>();
  for (const draw of draws) {
    const uvStream = drawUvStream(mesh, draw, uvWidths, bufferCount);
    if (uvStream === undefined) return undefined;
    if ((uvByPosition.get(draw.stream) ?? uvStream) !== uvStream) return undefined;
    uvByPosition.set(draw.stream, uvStream);
  }
  return uvByPosition;
}

/** Renumbers the drawn vertices densely in order of first use, per position stream. */
function remapVertices(indexData: Buffer, draws: MeshDraw[], buffers: ReadonlyMap<number, Buffer>) {
  const indices = new Uint32Array(draws.reduce((total, draw) => total + draw.count, 0));
  const remap = new Map<number, Map<number, number>>();
  let written = 0;
  let vertexCount = 0;
  for (const { start, count, base, stream } of draws) {
    const positions = buffers.get(stream)!;
    let local = remap.get(stream);
    if (!local) remap.set(stream, local = new Map());
    for (let i = start; i < start + count; i++) {
      const vertex = indexData.readUInt16LE(2 * i) + base;
      if (vertex < 0 || vertex * 12 + 12 > positions.length) return undefined;
      let mapped = local.get(vertex);
      if (mapped === undefined) local.set(vertex, mapped = vertexCount++);
      indices[written++] = mapped;
    }
  }
  return { indices, remap, vertexCount };
}

/** Copies one stream's used vertices. Returns false on an invalid position; an invalid UV only drops the UVs. */
function copyVertices(
  source: Buffer, local: ReadonlyMap<number, number>, target: Pick<ModelGeometry, "positions" | "uvs">, uvData: DataView | undefined, uvStride: number,
): boolean {
  const { positions } = target;
  let uvs = uvData && target.uvs;
  for (const [vertex, mapped] of local) {
    for (let i = 0; i < 3; i++) {
      const position = source.readFloatLE(vertex * 12 + 4 * i);
      if (!Number.isFinite(position)) return false;
      positions[mapped * 3 + i] = position;
    }
    if (!uvs) continue;
    const at = vertex * uvStride;
    const u = uvStride === 16 ? uvData!.getFloat32(at, true) : uvData!.getFloat16(at, true);
    const v = uvStride === 16 ? uvData!.getFloat32(at + 4, true) : uvData!.getFloat16(at + 2, true);
    uvs[mapped * 2] = u;
    uvs[mapped * 2 + 1] = v;
    // Both are widened from at most 32 bits, so their sum is finite exactly when each of them is.
    if (!Number.isFinite(u + v)) uvs = target.uvs = undefined;
  }
  return true;
}

async function readVertices(
  { remap, vertexCount }: { remap: ReadonlyMap<number, ReadonlyMap<number, number>>; vertexCount: number },
  buffers: ReadonlyMap<number, Buffer>, uvByPosition: ReadonlyMap<number, number> | undefined, uvWidths: ReadonlyMap<number, number>,
  bufferUris: string[], read: ReadF1Resource,
): Promise<Pick<ModelGeometry, "positions" | "uvs"> | undefined> {
  const vertices: Pick<ModelGeometry, "positions" | "uvs"> = {
    positions: new Float32Array(vertexCount * 3),
    uvs: uvByPosition && new Float32Array(vertexCount * 2),
  };
  for (const [stream, local] of remap) {
    const source = buffers.get(stream)!;
    let uvData: DataView | undefined;
    let uvStride = 0;
    if (vertices.uvs) {
      const uvStream = uvByPosition!.get(stream)!;
      uvStride = uvWidths.get(uvStream)!;
      const data = await read(bufferUris[uvStream]!, "GfxBufferRes").catch(() => undefined);
      if (data && data.length / uvStride === source.length / 12) {
        uvData = new DataView(data.buffer, data.byteOffset, data.byteLength);
      } else vertices.uvs = undefined;
    }
    if (!copyVertices(source, local, vertices, uvData, uvStride)) return undefined;
  }
  return vertices;
}

async function readIndexData(mesh: Buffer, { indexReference }: MeshTables, read: ReadF1Resource): Promise<Buffer | undefined> {
  const uri = referenceString(mesh, indexReference);
  const data = uri && await read(uri, "GfxBufferRes");
  return !data || data.length % 2 ? undefined : data;
}

async function loadMesh(name: string, read: ReadF1Resource): Promise<ModelGeometry | undefined> {
  const mesh = await read(name, "GfxMeshRes");
  const tables = mesh && readMeshTables(mesh);
  if (!tables) return undefined;
  const indexData = await readIndexData(mesh, tables, read);
  if (!indexData) return undefined;
  const bufferUris = readBufferUris(mesh, tables);
  if (!bufferUris) return undefined;
  const draws = readDraws(mesh, tables);
  if (!draws.length) return undefined;

  const { positionStreams, uvWidths } = classifyStreams(mesh, tables);
  const buffers = await readPositionBuffers(draws, indexData.length / 2, positionStreams, bufferUris, read);
  if (!buffers) return undefined;
  const remapped = remapVertices(indexData, draws, buffers);
  if (!remapped) return undefined;
  const uvByPosition = pairUvStreams(mesh, draws, uvWidths, tables.bufferCount);
  const vertices = await readVertices(remapped, buffers, uvByPosition, uvWidths, bufferUris, read);
  if (!vertices) return undefined;
  return { positions: vertices.positions, indices: remapped.indices, uvs: vertices.uvs, slots: readSlots(mesh, tables, draws) };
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

type Bindings = Map<string, Map<string, string> | undefined>;

interface SceneryTarget {
  meshes: F1SceneMesh[];
  cells: Map<string, Placement[]>;
  corridor: F1TrackCorridor;
}

/** Use a single authored LOD. Repeated trackside objects use their authored coarse geometry. */
async function loadModelGeometry(model: Buffer, coarse: boolean, read: ReadF1Resource): Promise<ModelGeometry | undefined> {
  const refs = meshReferences(model);
  if (coarse) refs.reverse();
  for (const mesh of refs) {
    const geometry = await loadMesh(mesh, read);
    if (geometry) return geometry;
  }
  return undefined;
}

async function bindVariant(
  key: string, unbound: SceneGeometry, slots: ModelGeometry["slots"], bindings: Bindings, read: ReadF1Resource,
): Promise<SceneGeometry | null> {
  if (!bindings.has(key)) bindings.set(key, await readMaterialBindings(key, read));
  const binding = bindings.get(key);
  return binding ? bindScenery(unbound, slots, binding) : unbound;
}

function addInstance(instance: Instance, geometry: SceneGeometry, tree: true | undefined, { meshes, cells, corridor }: SceneryTarget) {
  const { name, transform } = instance;
  if (!transform) {
    const selected = corridor.trim({ name, kind: "scenery", ...geometry, tree });
    if (selected) meshes.push(selected);
    return;
  }
  // Trees batch apart so the wireframe style can leave them out.
  const cellKey = `${Math.floor(transform[12]! / cellSize)},${Math.floor(transform[14]! / cellSize)}${geometry.uvs ? "" : ":plain"}${tree ? ":tree" : ""}`;
  let cell = cells.get(cellKey);
  if (!cell) cells.set(cellKey, cell = []);
  cell.push({ instance, geometry });
}

async function addInstances(
  instances: Instance[], { slots, ...unbound }: ModelGeometry, tree: true | undefined, bindings: Bindings, target: SceneryTarget, read: ReadF1Resource,
) {
  const variants = new Map<string, SceneGeometry | null>();
  for (const instance of instances) {
    let geometry: SceneGeometry | null | undefined = unbound;
    const key = instance.binding;
    if (key && slots.length) {
      geometry = variants.get(key);
      if (geometry === undefined) {
        geometry = await bindVariant(key, unbound, slots, bindings, read);
        variants.set(key, geometry);
      }
    }
    if (geometry) addInstance(instance, geometry, tree, target);
  }
}

function addBatches({ meshes, cells, corridor }: SceneryTarget) {
  for (const [cell, placements] of cells) {
    const selected = corridor.trim(buildBatch(`scenery:${cell}`, placements, cell.endsWith(":tree") || undefined));
    if (selected) meshes.push(selected);
  }
}

export async function loadF1Scenery(read: ReadF1Resource, layers: ReadonlySet<string>, meshes: F1SceneMesh[], corridor: F1TrackCorridor): Promise<number> {
  const models = new Map<string, Instance[]>();
  let omitted = 0;
  for (const layer of layers) {
    const data = await read(layer, "WOInstances");
    if (data) omitted += readInstances(data, models);
  }
  const target: SceneryTarget = { meshes, cells: new Map(), corridor };
  const bindings: Bindings = new Map();
  for (const [name, instances] of models) {
    const model = await read(name, "GfxModelRes");
    const nearby = model ? nearbyInstances(model, instances, corridor) : instances;
    if (!nearby.length) continue;
    const geometry = model && await loadModelGeometry(model, instances.length > 10, read);
    if (geometry) await addInstances(nearby, geometry, treeModel.test(name) || undefined, bindings, target, read);
    else omitted += nearby.length;
  }
  addBatches(target);
  return omitted;
}
