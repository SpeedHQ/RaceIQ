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
  /** TEXCOORD0 per local vertex; absent when the mesh's vertex layout has no readable UV0. */
  uvs?: Float32Array;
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

/**
 * `MatI` chunks in the order meshes index them. Each name record is followed by the material's slot number,
 * and chunk order often differs from slot order; files without a valid slot permutation keep chunk order.
 */
export function materialSlots(bytes: Uint8Array, chunks: readonly BurgChunk[]): BurgChunk[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const instances = chunks.filter(chunk => chunk.tag === "MatI");
  const slots: BurgChunk[] = [];
  for (const chunk of instances) {
    const slotAt = chunk.meta + 16 + (chunk.meta + 16 <= bytes.length ? view.getUint16(chunk.meta + 14, true) - 8 : 0);
    const slot = chunk.meta + 16 <= bytes.length && slotAt + 4 <= bytes.length && rev4CC(bytes, chunk.meta) === "Name" ? view.getUint32(slotAt, true) : -1;
    if (slot < 0 || slot >= instances.length || slots[slot]) return instances;
    slots[slot] = chunk;
  }
  return slots;
}

const MATERIAL_SOURCE = /game:\\media\\([^\0]+?)\.materialbin/i;

/** Lowercase `tracks\...\name` path of the material a `MatI` chunk instantiates. */
export function readMaterialSource(bytes: Uint8Array, chunk: BurgChunk): string | undefined {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset + chunk.offset, chunk.size).toString("latin1");
  return MATERIAL_SOURCE.exec(text)?.[1]?.toLowerCase();
}

const FORMAT_BYTES = new Map([[2, 16], [6, 12], [10, 8], [11, 8], [12, 8], [13, 8], [14, 8], [16, 8], [24, 4], [28, 4], [30, 4], [31, 4], [34, 4], [35, 4], [36, 4], [37, 4], [38, 4], [41, 4]]);
const FORMAT_FLOAT32X2 = 16;
const FORMAT_FLOAT16X2 = 34;
const FORMAT_UNORM16X2 = 35;

interface UvSource {
  slot: number;
  offset: number;
  format: number;
}

function readUvLayout(bytes: Uint8Array, view: DataView, chunk: BurgChunk): UvSource | undefined {
  let p = chunk.offset;
  const end = chunk.offset + chunk.size;
  const semanticCount = view.getUint16(p, true);
  p += 2;
  const semantics: string[] = [];
  for (let i = 0; i < semanticCount; i++) {
    const length = view.getInt32(p, true);
    if (length < 0 || p + 4 + length > end) return undefined;
    semantics.push(String.fromCharCode(...bytes.subarray(p + 4, p + 4 + length)));
    p += 4 + length;
  }
  const elementCount = view.getUint16(p, true);
  p += 2;
  if (p + elementCount * 20 > end) return undefined;
  const slotOffsets = new Map<number, number>();
  let uv: UvSource | undefined;
  for (let i = 0; i < elementCount; i++, p += 20) {
    const slot = view.getInt16(p + 4, true);
    const format = view.getInt32(p + 8, true);
    const aligned = view.getInt32(p + 12, true);
    const size = FORMAT_BYTES.get(format);
    if (size === undefined) return uv;
    const offset = aligned >= 0 ? aligned : slotOffsets.get(slot) ?? 0;
    slotOffsets.set(slot, offset + size);
    const supported = format === FORMAT_UNORM16X2 || format === FORMAT_FLOAT16X2 || format === FORMAT_FLOAT32X2;
    if (!uv && supported && semantics[view.getInt16(p, true)] === "TEXCOORD" && view.getInt16(p + 2, true) === 0) {
      uv = { slot, offset, format };
    }
  }
  return uv;
}

function halfToFloat(bits: number): number {
  const exponent = (bits >> 10) & 0x1f;
  const mantissa = bits & 0x3ff;
  const magnitude = exponent === 0 ? mantissa * 2 ** -24 : exponent === 31 ? (mantissa ? NaN : Infinity) : (1 + mantissa / 1024) * 2 ** (exponent - 15);
  return bits & 0x8000 ? -magnitude : magnitude;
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

  const materials = materialSlots(bytes, chunks)
    .map(c => readNameRecord(bytes, view, c.meta, bytes.length, nameCache) ?? "");

  // Attribute streams are laid end to end in the shared vertex index space; the position stream is the sum of them.
  const attributeBuffers: { chunk: BurgChunk; start: number; count: number; stride: number }[] = [];
  let attributeVertices = 0;
  for (const chunk of chunks) {
    if (chunk.tag !== "VerB" || chunk === posChunk) continue;
    const count = view.getUint32(chunk.offset, true);
    attributeBuffers.push({ chunk, start: attributeVertices, count, stride: view.getUint16(chunk.offset + 8, true) });
    attributeVertices += count;
  }
  const layoutChunks = chunks.filter(c => c.tag === "VLay");
  const uvLayouts = new Map<number, UvSource | undefined>();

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

    let uvs: Float32Array | undefined;
    const layoutIndex = o + 57 <= bytes.length ? view.getInt32(o + 49, true) : -1;
    const layoutChunk = layoutChunks[layoutIndex];
    if (layoutChunk) {
      if (!uvLayouts.has(layoutIndex)) uvLayouts.set(layoutIndex, readUvLayout(bytes, view, layoutChunk));
      const source = uvLayouts.get(layoutIndex);
      const bufferCount = view.getInt32(o + 53, true);
      for (let i = 0; source && i < bufferCount && o + 57 + (i + 1) * 16 <= bytes.length; i++) {
        const entry = o + 57 + i * 16;
        if (view.getUint32(entry + 4, true) !== source.slot) continue;
        const positionStart = view.getUint32(o + 57 + 12, true) / POSITION_STRIDE;
        const buffer = attributeBuffers.find(b => positionStart >= b.start && positionStart < b.start + b.count);
        if (!buffer || buffer.stride !== view.getUint32(entry + 8, true) || buffer.chunk.offset + 16 + buffer.count * buffer.stride > bytes.length) break;
        const stride = buffer.stride;
        // Mesh v1.5+ stores {uOffset, uScale, vOffset, vScale} per UV channel after the buffer usages and constant buffer ids.
        const transformAt = o + 57 + bufferCount * 16 + 8 + 4 + Math.max(0, view.getInt32(o + 57 + bufferCount * 16 + 8, true)) * 4 + 4;
        const hasTransform = transformAt + 16 <= chunk.offset + chunk.size;
        const uOffset = hasTransform ? view.getFloat32(transformAt, true) : 0;
        const uScale = hasTransform ? view.getFloat32(transformAt + 4, true) : 1;
        const vOffset = hasTransform ? view.getFloat32(transformAt + 8, true) : 0;
        const vScale = hasTransform ? view.getFloat32(transformAt + 12, true) : 1;
        if (uScale === 0 && vScale === 0) break;
        const start = buffer.chunk.offset + 16 + source.offset - buffer.start * stride;
        uvs = new Float32Array(globals.length * 2);
        for (let local = 0; local < globals.length; local++) {
          const at = start + globals[local]! * stride;
          if (source.format === FORMAT_UNORM16X2) {
            uvs[local * 2] = uOffset + (view.getUint16(at, true) / 65535) * uScale;
            uvs[local * 2 + 1] = vOffset + (view.getUint16(at + 2, true) / 65535) * vScale;
          } else if (source.format === FORMAT_FLOAT16X2) {
            uvs[local * 2] = uOffset + halfToFloat(view.getUint16(at, true)) * uScale;
            uvs[local * 2 + 1] = vOffset + halfToFloat(view.getUint16(at + 2, true)) * vScale;
          } else {
            uvs[local * 2] = uOffset + view.getFloat32(at, true) * uScale;
            uvs[local * 2 + 1] = vOffset + view.getFloat32(at + 4, true) * vScale;
          }
        }
        break;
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
      ...(uvs ? { uvs } : {}),
    });
  }

  if (meshes.length === 0) throw new Error("modelbin: no geometry meshes");
  return { bbox: { min: bboxMin, max: bboxMax }, materials, meshes };
}
