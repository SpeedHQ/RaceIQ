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
const treeLodSlots = 4;
const treeIndexByteLimit = 300;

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

type ReadRange = (offset: number, length: number) => Buffer;

// Read ahead only a small prefix of a skipped payload, then seek past the rest.
const meshProbeSize = 64;
const meshMetadataByteLimit = 1024 * 1024;

class SparseWire {
  private start = 0;
  private probe?: Buffer;
  private probeStart = 0;

  constructor(private readonly read: ReadRange, private offset: number, private readonly end: number) {}

  get done(): boolean { return this.offset === this.end; }
  get length(): number { return this.offset - this.start; }

  child(): SparseWire {
    const child = new SparseWire(this.read, this.start, this.offset);
    child.probe = this.probe;
    child.probeStart = this.probeStart;
    return child;
  }

  private byte(): number {
    if (this.done) throw new Error("Truncated EVO mesh field");
    if (!this.probe || this.offset >= this.probeStart + this.probe.length) {
      this.probeStart = this.offset;
      this.probe = this.read(this.offset, Math.min(meshProbeSize, this.end - this.offset));
    }
    return this.probe[this.offset++ - this.probeStart]!;
  }

  private uint32(): number {
    let value = 0;
    for (let shift = 0; shift <= 28; shift += 7) {
      const byte = this.byte();
      if (shift === 28 && byte > 15) throw new Error("EVO mesh varint exceeds uint32");
      value |= (byte & 127) << shift;
      if (byte < 128) return value >>> 0;
    }
    throw new Error("Invalid EVO mesh varint");
  }

  next(): number {
    const tag = this.uint32();
    if (tag < 8) throw new Error("Invalid EVO mesh field number");
    let size = 0;
    switch (tag & 7) {
      case 0:
        for (let i = 0; ; i++) {
          const byte = this.byte();
          if (i === 9 && byte > 1) throw new Error("Invalid EVO mesh varint");
          if (byte < 128) break;
        }
        break;
      case 1: size = 8; break;
      case 2: size = this.uint32(); break;
      case 5: size = 4; break;
      default: throw new Error(`Unsupported EVO mesh wire type ${tag & 7}`);
    }
    this.start = this.offset;
    this.offset += size;
    if (this.offset > this.end) throw new Error("Truncated EVO mesh field");
    return tag;
  }

  bytes(): Buffer {
    const start = this.start - this.probeStart;
    if (this.probe && start >= 0 && start + this.length <= this.probe.length) {
      return this.probe.subarray(start, start + this.length);
    }
    return this.read(this.start, this.length);
  }
}

function meshBlockHeader(tag: number, length: number): Buffer {
  const bytes: number[] = [];
  for (let value of [tag, length]) {
    while (value >= 128) {
      bytes.push((value & 127) | 128);
      value >>>= 7;
    }
    bytes.push(value);
  }
  return Buffer.from(bytes);
}

// The result is protobuf for indexing only, not a decodable geometry buffer.
export function readMeshMetadata(size: number, readRange: ReadRange): Buffer {
  if (!Number.isSafeInteger(size) || size < 0) throw new RangeError("Invalid EVO mesh size");
  let budget = meshMetadataByteLimit;
  const read: ReadRange = (offset, length) => {
    budget -= length;
    if (budget < 0) throw new Error("EVO mesh metadata exceeds read limit");
    const bytes = readRange(offset, length);
    if (bytes.length !== length) throw new Error("Truncated EVO mesh range");
    return bytes;
  };

  const chunks: Buffer[] = [];
  let outputSize = 0;
  const push = (bytes: Buffer) => {
    chunks.push(bytes);
    outputSize += bytes.length;
  };
  const block = (tag: number, body: () => void) => {
    const index = chunks.length;
    chunks.length++;
    const start = outputSize;
    body();
    const header = meshBlockHeader(tag, outputSize - start);
    chunks[index] = header;
    outputSize += header.length;
  };
  const copy = (tag: number, wire: SparseWire) => {
    push(meshBlockHeader(tag, wire.length));
    push(wire.bytes());
  };

  let lodSlots = treeLodSlots;
  let topBounds = 0;
  const top = new SparseWire(read, 0, size);
  while (!top.done && (topBounds !== 3 || lodSlots > 0)) {
    const tag = top.next();
    if (topBounds !== 3 && (tag === 50 || tag === 58)) {
      copy(tag, top);
      topBounds |= tag === 50 ? 1 : 2;
    } else if (tag === 42 && lodSlots > 0) {
      const first = lodSlots === treeLodSlots;
      lodSlots--;
      const lod = top.child();
      block(tag, () => {
        let lodBounds = 0;
        let sawIndices = false;
        while (!lod.done) {
          const lodTag = lod.next();
          if (lodBounds !== 3 && (lodTag === 138 || lodTag === 146)) {
            copy(lodTag, lod);
            lodBounds |= lodTag === 138 ? 1 : 2;
          } else if (!sawIndices && lodTag === 90) {
            sawIndices = true;
            if (lod.length > 0 && lod.length <= treeIndexByteLimit) {
              // Tree selection depends only on packed byte length, not index values.
              push(meshBlockHeader(lodTag, lod.length));
              push(Buffer.alloc(lod.length));
              lodSlots = 0;
            } else if (!first) break;
          } else if (first && lodTag === 34) {
            const section = lod.child();
            while (!section.done) {
              if (section.next() !== 34) continue;
              block(lodTag, () => copy(34, section));
              break;
            }
          }
          if (!first && sawIndices && lodBounds === 3) break;
        }
      });
    }
  }
  return Buffer.concat(chunks, outputSize);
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
  if (count && !/\.material$/i.test(material)) throw new Error("Missing EVO mesh section material path");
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
  let remaining = treeLodSlots;
  for (const [, lod] of fields(buf, 2, 5)) {
    // Known trees only have visual LODs in slots 0–3. Slot 4 can be a shadow mesh.
    // Each packed index uses at least one byte, so this caps detail at 100 triangles per tree.
    const indices = block(lod, 11);
    if (indices?.length && indices.length <= treeIndexByteLimit) return lod;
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

  // Brands Hatch LOD sections partition the triangle list, giving its exact index count. Some Eifel road
  // meshes also carry empty sections; they draw nothing and are dropped.
  let indexCount = 0;
  for (let i = groups.length - 1; i >= 0; i--) if (groups[i]!.count === 0) groups.splice(i, 1);
  for (const { start, count } of groups) {
    if (start !== indexCount || count % 3 !== 0) {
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
