import { endianness } from "node:os";
import { block, fields } from "./scene-wire";

interface MeshGroup {
  start: number;
  count: number;
  material: string;
}

interface Mesh {
  positions: Float32Array;
  normals: Float32Array | null;
  uvs: Float32Array;
  uvChannels: (Float32Array | null)[];
  indices: Uint32Array;
  groups: MeshGroup[];
}

const littleEndian = endianness() === "LE";

class Wire {
  private offset = 0;

  private readonly buffer: Buffer;
  constructor(buffer: Buffer) {
    this.buffer = buffer;
  }

  get done(): boolean {
    return this.offset === this.buffer.length;
  }

  private advance(size: number): number {
    const start = this.offset;
    this.offset += size;
    if (this.offset > this.buffer.length) throw new Error("Truncated EVO mesh field");
    return start;
  }

  uint32(): number {
    let value = 0;
    for (let shift = 0; shift <= 28; shift += 7) {
      const byte = this.buffer[this.advance(1)]!;
      if (shift === 28 && byte > 15) throw new Error("EVO mesh varint exceeds uint32");
      value |= (byte & 127) << shift;
      if (byte < 128) return value >>> 0;
    }
    throw new Error("Invalid EVO mesh varint");
  }

  tag(): number {
    const tag = this.uint32();
    if (tag < 8) throw new Error("Invalid EVO mesh field number");
    return tag;
  }

  float32(): number {
    return this.buffer.readFloatLE(this.advance(4));
  }

  bytes(tag: number): Buffer {
    if ((tag & 7) !== 2) throw new Error(`Expected EVO mesh bytes at field ${tag >>> 3}`);
    const size = this.uint32();
    const start = this.advance(size);
    return this.buffer.subarray(start, this.offset);
  }

  skip(tag: number): void {
    switch (tag & 7) {
      case 0:
        for (let i = 0; i < 10; i++) {
          const byte = this.buffer[this.advance(1)]!;
          if (i === 9 && byte > 1) break;
          if (byte < 128) return;
        }
        throw new Error("Invalid EVO mesh varint");
      case 1:
        this.advance(8);
        return;
      case 2:
        this.advance(this.uint32());
        return;
      case 5:
        this.advance(4);
        return;
      default:
        throw new Error(`Unsupported EVO mesh wire type ${tag & 7}`);
    }
  }
}

function decodeGroup(wire: Wire): MeshGroup {
  let start = 0;
  let count = 0;
  let material = "";
  while (!wire.done) {
    const tag = wire.tag();
    switch (tag) {
      case 16:
        start = wire.uint32();
        break;
      case 24:
        count = wire.uint32();
        break;
      case 34:
        material = wire.bytes(tag).toString("utf8");
        break;
      default:
        wire.skip(tag);
    }
  }
  if (!/\.material$/i.test(material)) throw new Error("Missing EVO mesh section material path");
  return { start, count, material };
}

function decodeFloats(bytes: Buffer): Float32Array {
  // Wire fields may start unaligned. Keep compact arrays without retaining the source mesh buffer.
  const values = new Float32Array(bytes.length / 4);
  if (littleEndian) {
    new Uint8Array(values.buffer).set(bytes);
  } else {
    for (let i = 0; i < values.length; i++) values[i] = bytes.readFloatLE(i * 4);
  }
  return values;
}

export type MeshBounds = [minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number];

function readBounds(wire: Wire, minTag: number, maxTag: number): MeshBounds {
  const bounds: MeshBounds = [0, 0, 0, 0, 0, 0];
  let found = 0;
  while (!wire.done && found !== 3) {
    const tag = wire.tag();
    if (tag !== minTag && tag !== maxTag) {
      wire.skip(tag);
      continue;
    }
    const point = new Wire(wire.bytes(tag));
    const offset = tag === minTag ? 0 : 3;
    while (!point.done) {
      const axis = point.tag();
      if (axis === 13 || axis === 21 || axis === 29) bounds[offset + (axis >>> 3) - 1] = point.float32();
      else point.skip(axis);
    }
    found |= tag === minTag ? 1 : 2;
  }
  if (found !== 3 || !bounds.every(Number.isFinite) ||
      bounds[0] > bounds[3] || bounds[1] > bounds[4] || bounds[2] > bounds[5]) {
    throw new Error("Invalid EVO mesh bounds");
  }
  return bounds;
}

function boundsWithLod(buf: Buffer, lod: Wire): MeshBounds {
  const bounds = readBounds(new Wire(buf), 50, 58);
  const lodBounds = readBounds(lod, 138, 146);
  // Some mesh headers understate the selected geometry's extents.
  for (let axis = 0; axis < 3; axis++) {
    bounds[axis] = Math.min(bounds[axis]!, lodBounds[axis]!);
    bounds[axis + 3] = Math.max(bounds[axis + 3]!, lodBounds[axis + 3]!);
  }
  return bounds;
}

export function meshBounds(buf: Buffer): MeshBounds {
  return boundsWithLod(buf, firstMeshLod(buf));
}

function treeMeshLod(buf: Buffer): Buffer | undefined {
  let remaining = 4;
  for (const [, lod] of fields(buf, 2, 5)) {
    // Known trees only have visual LODs in slots 0–3. Slot 4 can be a shadow mesh.
    // Each packed index uses at least one byte, so this caps detail at 100 triangles per tree.
    const indices = block(lod, 11);
    if (indices?.length && indices.length <= 300) return lod;
    if (--remaining === 0) break;
  }
}

export function treeMeshBounds(buf: Buffer): MeshBounds | undefined {
  const lod = treeMeshLod(buf);
  if (lod) return boundsWithLod(buf, new Wire(lod));
}

function firstMeshLod(buf: Buffer): Wire {
  const top = new Wire(buf);
  while (!top.done) {
    const tag = top.tag();
    if (tag === 42) return new Wire(top.bytes(tag));
    top.skip(tag);
  }
  throw new Error("Missing EVO mesh LOD0");
}

// Schema-less protobuf mesh: https://github.com/Wackyhcky/EVO2UE/blob/main/FORMAT_NOTES.md#mesh
export function decodeMesh(buf: Buffer, treeDetail = false): Mesh {
  const treeLod = treeDetail ? treeMeshLod(buf) : undefined;
  if (treeDetail && !treeLod) throw new Error("Missing bounded EVO tree LOD");
  const lod = treeLod ? new Wire(treeLod) : firstMeshLod(buf);

  const groups: MeshGroup[] = [];
  let positionBytes: Buffer | undefined;
  let normalBytes: Buffer | undefined;
  const uvBytes: (Buffer | undefined)[] = [undefined, undefined, undefined, undefined];
  let indexBytes: Buffer | undefined;
  while (!lod.done) {
    const tag = lod.tag();
    switch (tag >>> 3) {
      case 4:
        groups.push(decodeGroup(new Wire(lod.bytes(tag))));
        break;
      case 5:
        if (positionBytes) throw new Error("Multiple EVO mesh position fields");
        positionBytes = lod.bytes(tag);
        break;
      case 6:
        if (normalBytes) throw new Error("Multiple EVO mesh normal fields");
        normalBytes = lod.bytes(tag);
        break;
      case 7:
      case 14:
      case 15:
      case 16: {
        const channel = tag >>> 3 === 7 ? 0 : (tag >>> 3) - 13;
        if (uvBytes[channel]) throw new Error(`Multiple EVO mesh UV${channel} fields`);
        uvBytes[channel] = lod.bytes(tag);
        break;
      }
      case 11:
        if (indexBytes) throw new Error("Multiple EVO mesh index fields");
        indexBytes = lod.bytes(tag);
        break;
      default:
        lod.skip(tag);
    }
  }

  if (!positionBytes?.length || positionBytes.length % 12 !== 0) {
    throw new Error("Invalid EVO mesh positions");
  }
  const vertexCount = positionBytes.length / 12;
  if (normalBytes?.length && normalBytes.length !== positionBytes.length) {
    throw new Error("Invalid EVO mesh normal length");
  }
  if (uvBytes[0]?.length !== vertexCount * 8) throw new Error("Invalid EVO mesh UV0 length");
  for (let channel = 1; channel < uvBytes.length; channel++) {
    const bytes = uvBytes[channel];
    if (bytes?.length && bytes.length !== vertexCount * 8) throw new Error(`Invalid EVO mesh UV${channel} length`);
  }

  // Brands Hatch LOD sections partition the triangle list, giving its exact index count.
  let indexCount = 0;
  for (const { start, count } of groups) {
    if (start !== indexCount || count === 0 || count % 3 !== 0) {
      throw new Error("Invalid EVO mesh triangle section range");
    }
    indexCount += count;
  }
  if (!indexBytes || indexCount === 0 || indexCount > indexBytes.length) {
    throw new Error("Invalid EVO mesh index length");
  }
  const packed = new Wire(indexBytes);
  const indices = new Uint32Array(indexCount);
  for (let i = 0; i < indexCount; i++) {
    const index = packed.uint32();
    if (index >= vertexCount) throw new Error("EVO mesh index exceeds vertex count");
    indices[i] = index;
  }
  if (!packed.done) throw new Error("EVO mesh has indices outside its sections");

  const uvChannels = uvBytes.map(bytes => bytes?.length ? decodeFloats(bytes) : null);
  return {
    positions: decodeFloats(positionBytes),
    normals: normalBytes?.length ? decodeFloats(normalBytes) : null,
    uvs: uvChannels[0]!,
    uvChannels,
    indices,
    groups,
  };
}
