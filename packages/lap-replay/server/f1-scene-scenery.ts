import type { F1SceneMesh, ReadF1Resource } from "./f1-scene-geometry.js";

interface Instance {
  name: string;
  transform: Float32Array | undefined;
}

interface ModelGeometry {
  positions: Float32Array;
  indices: Uint32Array;
}

interface Placement {
  instance: Instance;
  geometry: ModelGeometry;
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
    const model = field(field(overrides, "Model"), "model");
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
    const name = nameRef === undefined ? uri : text(nameRef) ?? uri;
    const key = uri.replace(/\?context=render$/, "?model");
    let instances = models.get(key);
    if (!instances) models.set(key, instances = []);
    instances.push({ name, transform });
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

  // EGO declaration format 47 is a float32 XYZ position. Only support standalone position streams.
  const positionStreams = new Map<number, boolean>();
  for (let i = 0; i < elementCount; i++) {
    const offset = elements + 20 * i;
    const stream = mesh.readUInt32LE(offset);
    const position = mesh.readUInt32LE(offset + 4) === 0 && mesh.readUInt32LE(offset + 8) === 1
      && mesh.readUInt32LE(offset + 12) === 0 && mesh.readUInt32LE(offset + 16) === 47;
    positionStreams.set(stream, !positionStreams.has(stream) && position);
  }
  const buffers = new Map<number, Buffer>();
  const drawTable = Array.from({ length: draws }, (_, i) => {
    const at = 60 + 88 * i;
    return {
      topology: mesh.readUInt32LE(at + 20), width: mesh.readUInt32LE(at + 24), start: mesh.readUInt32LE(at + 28),
      count: mesh.readUInt32LE(at + 32), base: mesh.readInt32LE(at + 36), stream: mesh.readUInt32LE(at + 72),
    };
  });
  let indexCount = 0;
  for (const { topology, width, start, count, stream } of drawTable) {
    if (!count) continue;
    if (topology !== 4 || width !== 2 || count % 3 || start + count > indexData.length / 2
      || !positionStreams.get(stream) || stream >= bufferUris.length) return undefined;
    if (!buffers.has(stream)) {
      const positions = await read(bufferUris[stream]!, "GfxBufferRes");
      if (!positions || positions.length % 12) return undefined;
      buffers.set(stream, positions);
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
  for (const [stream, local] of remap) {
    const buffer = buffers.get(stream)!;
    for (const [vertex, mapped] of local) {
      for (let i = 0; i < 3; i++) {
        const position = buffer.readFloatLE(vertex * 12 + 4 * i);
        if (!Number.isFinite(position)) return undefined;
        positions[mapped * 3 + i] = position;
      }
    }
  }
  return { positions, indices };
}

function buildBatch(name: string, placements: Placement[]): F1SceneMesh {
  if (placements.length === 1 && !placements[0]!.instance.transform) {
    return { name, kind: "scenery", ...placements[0]!.geometry };
  }
  const positions = new Float32Array(placements.reduce((total, placement) => total + placement.geometry.positions.length, 0));
  const indices = new Uint32Array(placements.reduce((total, placement) => total + placement.geometry.indices.length, 0));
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
    positionOffset += geometry.positions.length;
    indexOffset += geometry.indices.length;
  }
  return { name, kind: "scenery", positions, indices };
}

export async function loadF1Scenery(read: ReadF1Resource, layers: ReadonlySet<string>, meshes: F1SceneMesh[]): Promise<number> {
  const models = new Map<string, Instance[]>();
  let omitted = 0;
  for (const layer of layers) {
    const data = await read(layer, "WOInstances");
    if (data) omitted += readInstances(data, models);
  }
  const cells = new Map<string, Placement[]>();
  for (const [name, instances] of models) {
    const model = await read(name, "GfxModelRes");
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
      omitted += instances.length;
      continue;
    }
    for (const instance of instances) {
      if (!instance.transform) {
        meshes.push({ name: instance.name, kind: "scenery", ...geometry });
        continue;
      }
      const key = `${Math.floor(instance.transform[12]! / cellSize)},${Math.floor(instance.transform[14]! / cellSize)}`;
      let cell = cells.get(key);
      if (!cell) cells.set(key, cell = []);
      cell.push({ instance, geometry });
    }
  }
  for (const [cell, placements] of cells) meshes.push(buildBatch(`scenery:${cell}`, placements));
  return omitted;
}
