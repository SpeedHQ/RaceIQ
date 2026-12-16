import { readBurgChunks, rev4CC, type BurgChunk } from "./burg";

export type Vec3 = [number, number, number];

export interface ModelbinBbox {
  min: Vec3;
  max: Vec3;
}

export interface DecodedModelMesh {
  name: string | undefined;
  lod: number;
  lodMask: number;
  material: string | undefined;
  positions: Float32Array;
  indices: Uint32Array;
}

export interface DecodedModelbin {
  bbox: ModelbinBbox;
  materials: string[];
  meshes: DecodedModelMesh[];
}

const POSITION_STRIDE = 8;
const POSITION_ELEMENTS = 1;
const POSITION_FORMAT = 13;
const POSITION_BIAS = 32767;
const POSITION_DIVISOR = 65534;

function readNameRecord(
  bytes: Uint8Array,
  view: DataView,
  meta: number,
  limit: number,
  cache: Map<number, string | undefined>,
): string | undefined {
  if (cache.has(meta)) return cache.get(meta);
  let name: string | undefined;
  if (meta >= 0 && meta + 16 <= limit && rev4CC(bytes, meta) === "Name") {
    const nameLen = view.getUint16(meta + 14, true) - 8;
    if (nameLen >= 0 && meta + 16 + nameLen <= limit) {
      let text = "";
      for (let i = 0; i < nameLen; i++) text += String.fromCharCode(bytes[meta + 16 + i]);
      name = text;
    }
  }
  cache.set(meta, name);
  return name;
}

function findPositionChunk(bytes: Uint8Array, view: DataView, chunks: BurgChunk[]): BurgChunk {
  const matches = chunks.filter(c => {
    if (c.tag !== "VerB" || c.offset + 16 > bytes.length) return false;
    return (
      view.getUint16(c.offset + 8, true) === POSITION_STRIDE &&
      view.getUint16(c.offset + 10, true) === POSITION_ELEMENTS &&
      view.getUint16(c.offset + 12, true) === POSITION_FORMAT
    );
  });
  if (matches.length === 0) throw new Error("modelbin: missing position VerB buffer");
  if (matches.length > 1) throw new Error("modelbin: multiple position VerB buffers unsupported");
  return matches[0];
}

export function decodeModelbin(bytes: Uint8Array): DecodedModelbin {
  const chunks = readBurgChunks(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nameCache = new Map<number, string | undefined>();

  const modlChunk = chunks.find(c => c.tag === "Modl");
  if (!modlChunk) throw new Error("modelbin: missing Modl chunk");
  const modlMeta = modlChunk.meta;
  if (modlMeta + 8 > bytes.length || rev4CC(bytes, modlMeta) !== "BBox") {
    throw new Error("modelbin: missing Modl BBox record");
  }
  const bboxHeaderSize = view.getUint16(modlMeta + 6, true);
  if (bboxHeaderSize < 8 || bboxHeaderSize > 64 || modlMeta + bboxHeaderSize + 24 > bytes.length) {
    throw new Error("modelbin: invalid Modl BBox header");
  }
  const bboxMin: Vec3 = [
    view.getFloat32(modlMeta + bboxHeaderSize, true),
    view.getFloat32(modlMeta + bboxHeaderSize + 4, true),
    view.getFloat32(modlMeta + bboxHeaderSize + 8, true),
  ];
  const bboxMax: Vec3 = [
    view.getFloat32(modlMeta + bboxHeaderSize + 12, true),
    view.getFloat32(modlMeta + bboxHeaderSize + 16, true),
    view.getFloat32(modlMeta + bboxHeaderSize + 20, true),
  ];
  for (let i = 0; i < 3; i++) {
    if (!Number.isFinite(bboxMin[i]) || !Number.isFinite(bboxMax[i])) {
      throw new Error("modelbin: non-finite Modl BBox");
    }
  }
  const bboxRange: Vec3 = [bboxMax[0] - bboxMin[0], bboxMax[1] - bboxMin[1], bboxMax[2] - bboxMin[2]];

  const posChunk = findPositionChunk(bytes, view, chunks);
  const posDataStart = posChunk.offset + 16;
  const vertexBufferCount = view.getUint32(posChunk.offset, true);
  if (posDataStart + vertexBufferCount * POSITION_STRIDE > bytes.length) {
    throw new Error("modelbin: position buffer out of bounds");
  }

  const indexChunk = chunks.find(c => c.tag === "IndB");
  if (!indexChunk) throw new Error("modelbin: missing IndB chunk");
  const indexCount = view.getUint32(indexChunk.offset, true);
  const indexDataStart = indexChunk.offset + 16;
  if (indexDataStart + indexCount * 4 > bytes.length) {
    throw new Error("modelbin: index buffer out of bounds");
  }

  const materials = chunks
    .filter(c => c.tag === "MatI")
    .map(c => readNameRecord(bytes, view, c.meta, bytes.length, nameCache) ?? "");

  const meshes: DecodedModelMesh[] = [];
  const seenStamps = new Int32Array(vertexBufferCount);
  const localOf = new Int32Array(vertexBufferCount);
  let stamp = 0;

  for (const chunk of chunks) {
    if (chunk.tag !== "Mesh" || chunk.offset + 37 > bytes.length) continue;
    const o = chunk.offset;
    const materialIndex = view.getUint16(o, true);
    if (materialIndex === 0xffff) continue;
    const lodMask = view.getUint16(o + 4, true);
    const lod = bytes[o + 6];
    const indexStart = view.getUint32(o + 25, true);
    const meshIndexCount = view.getUint32(o + 33, true);
    if (meshIndexCount === 0 || meshIndexCount % 3 !== 0) continue;
    if (indexStart + meshIndexCount > indexCount) {
      throw new Error("modelbin: mesh index range out of bounds");
    }

    stamp++;
    const mark = stamp;
    const globals: number[] = [];
    const localIndices = new Uint32Array(meshIndexCount);
    for (let k = 0; k < meshIndexCount; k++) {
      const g = view.getUint32(indexDataStart + (indexStart + k) * 4, true);
      if (g >= vertexBufferCount) throw new Error("modelbin: mesh index out of vertex range");
      let local: number;
      if (seenStamps[g] === mark) {
        local = localOf[g];
      } else {
        local = globals.length;
        seenStamps[g] = mark;
        localOf[g] = local;
        globals.push(g);
      }
      localIndices[k] = local;
    }
    if (globals.length === 0) continue;

    const positions = new Float32Array(globals.length * 3);
    for (let local = 0; local < globals.length; local++) {
      const p = posDataStart + globals[local] * POSITION_STRIDE;
      for (let axis = 0; axis < 3; axis++) {
        const raw = view.getInt16(p + axis * 2, true);
        positions[local * 3 + axis] =
          bboxMin[axis] + ((raw + POSITION_BIAS) / POSITION_DIVISOR) * bboxRange[axis];
      }
    }

    const materialName = materialIndex < materials.length ? materials[materialIndex] : undefined;
    meshes.push({
      name: readNameRecord(bytes, view, chunk.meta, bytes.length, nameCache),
      lod,
      lodMask,
      material: materialName ? materialName : undefined,
      positions,
      indices: localIndices,
    });
  }

  if (meshes.length === 0) throw new Error("modelbin: no geometry meshes");
  return { bbox: { min: bboxMin, max: bboxMax }, materials, meshes };
}
