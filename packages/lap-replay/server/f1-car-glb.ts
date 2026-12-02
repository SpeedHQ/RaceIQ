import { openF1Erp, type F1ErpArchive } from "./f1-erp.js";

const car = "eaid://f1_2025_vehicle_package/teams/mclaren/idf/mclaren.idf";
const bodySlots: Record<string, true> = {
  body: true, detail: true, carbon_tile_1: true, carbon_tile_3: true, generic: true, glass: true,
  mirror_left: true, mirror_right: true, "rear light": true,
};
const replacedBone = /^(?:wheel_|disc_|hub_caliper_|steering_wheel$|left_paddle$|right_paddle$|mix_dial$|tyre_dial$)/;
const axleBones = ["wheel_fl", "wheel_fr", "wheel_bl", "wheel_br"];
const positionStride = 12;
const normalStride = 8;

type Point = [number, number, number];
type Part = { position: Point; rootAttached: boolean; replaced: boolean };

function requireLayout(condition: unknown): asserts condition {
  if (!condition) throw new Error("Unsupported F1 25 McLaren chassis layout");
}

function stringAt(data: Buffer, at: number, end: number): string {
  requireLayout(at < end && end <= data.length);
  const zero = data.indexOf(0, at);
  requireLayout(zero > at && zero < end);
  return data.toString("ascii", at, zero);
}

function readPart(data: Buffer, at: number, replaced: boolean): Part {
  const position: Point = [data.readFloatLE(at + 8), data.readFloatLE(at + 12), data.readFloatLE(at + 16)];
  requireLayout(position.every(Number.isFinite));
  // The active chassis bones have no bind rotation or scale. Articulated steering is excluded.
  const rootAttached = data.readInt32LE(at + 4) === 0 && [20, 24, 28].every(i => data.readFloatLE(at + i) === 0)
    && [32, 36, 40, 44].every(i => data.readFloatLE(at + i) === 1);
  return { position, rootAttached, replaced };
}

function readBindPose(data: Buffer) {
  const nodeTable = 12, nodeBytes = 120;
  const nodes = data.readUInt16LE(0), bones = data.readUInt16LE(2);
  const palette = nodeTable + nodeBytes * nodes;
  const names = palette + 2 * bones;
  const end = names + data.readUInt32LE(4);
  requireLayout(nodes > 1 && bones > 0 && end <= data.length);
  requireLayout(data.readInt32LE(nodeTable + 4) === -1
    && [8, 12, 16, 20, 24, 28].every(i => data.readFloatLE(nodeTable + i) === 0)
    && [32, 36, 40, 44].every(i => data.readFloatLE(nodeTable + i) === 1));
  // LOD vertex skin records index this palette, not the model hierarchy directly.
  const wheels = new Map<string, Point>();
  const parts = Array.from({ length: bones }, (_, i) => {
    const node = data.readUInt16LE(palette + 2 * i);
    requireLayout(node < nodes);
    const at = nodeTable + nodeBytes * node;
    const name = stringAt(data, names + data.readUInt32LE(at), end);
    const part = readPart(data, at, replacedBone.test(name));
    if (axleBones.includes(name)) {
      requireLayout(part.rootAttached);
      wheels.set(name, part.position);
    }
    return part;
  });
  requireLayout(wheels.size === axleBones.length);
  const center: Point = [0, 0, 0];
  for (const [x, y, z] of wheels.values()) {
    center[0] += x / 4;
    center[1] += y / 4;
    center[2] += z / 4;
  }
  return { parts, center };
}

async function resource(archive: F1ErpArchive, name: string, type: string, fragment = 0): Promise<Buffer> {
  const entry = archive.getResource(name);
  requireLayout(entry?.type === type && entry.fragments[fragment]);
  return archive.readFragment(entry, fragment);
}

function readDraws(mesh: Buffer) {
  const drawCount = mesh.readUInt32LE(0), streams = mesh.readUInt32LE(4);
  const references = 76 + mesh.readUInt32LE(20), indexReference = 76 + mesh.readUInt32LE(24);
  const slots = 76 + mesh.readUInt32LE(28), slotsEnd = 76 + mesh.readUInt32LE(32);
  const elements = 76 + mesh.readUInt32LE(40), elementsEnd = 76 + mesh.readUInt32LE(44);
  requireLayout(mesh.readUInt32LE(8) === 1 && mesh.readUInt32LE(52) === 88 * drawCount
    && 60 + 88 * drawCount <= references && references < indexReference && indexReference < slots
    && slots < slotsEnd && slotsEnd <= elements && elementsEnd === elements + 20 * mesh.readUInt32LE(36)
    && elementsEnd + streams * 8 <= mesh.length);
  let offset = references;
  const uris = Array.from({ length: streams }, () => {
    const uri = stringAt(mesh, offset, indexReference);
    offset += uri.length + 1;
    return uri;
  });
  const indexUri = stringAt(mesh, indexReference, slots);
  const formats = (stream: number, usage: number, format: number) => {
    requireLayout(stream < streams);
    const descriptor = elementsEnd + 8 * stream;
    const at = elements + 20 * mesh.readUInt32LE(descriptor + 4);
    return mesh.readUInt32LE(descriptor) === 1 && at < elementsEnd
      && mesh.readUInt32LE(at + 8) === usage && mesh.readUInt32LE(at + 16) === format;
  };
  const draws = [];
  // Keep physical chassis draws, not shader overlays, wheel assemblies or cockpit controls.
  for (let i = 0; i < drawCount; i++) {
    const at = 60 + 88 * i;
    const slot = stringAt(mesh, slots + mesh.readUInt32LE(at + 64), slotsEnd);
    if (!Object.hasOwn(bodySlots, slot)) continue;
    const stream = mesh.readUInt32LE(at + 72), streamCount = mesh.readUInt32LE(at + 16);
    requireLayout(streamCount === 5 || streamCount === 6);
    const skin = stream + streamCount - 1;
    const skinStride = formats(skin, 7, 31) ? 8 : formats(skin, 7, 13) ? 4 : 0;
    const first = mesh.readUInt32LE(at + 28), count = mesh.readUInt32LE(at + 32), base = mesh.readInt32LE(at + 36);
    requireLayout(mesh.readUInt32LE(at + 20) === 4 && mesh.readUInt32LE(at + 24) === 2 && count % 3 === 0
      && formats(stream, 1, 47) && formats(stream + 1, 2, 35) && skinStride);
    draws.push({ stream, skin, skinStride, first, count, base });
  }
  requireLayout(draws.length > 0);
  return { uris, indexUri, draws };
}

function packGlb(vertices: Float32Array, indices: Uint32Array, min: Point, max: Point): Uint8Array {
  const binLength = vertices.byteLength + indices.byteLength;
  const json = Buffer.from(JSON.stringify({
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ name: "McLaren MCL39 chassis", primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 }] }],
    buffers: [{ byteLength: binLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: vertices.byteLength, byteStride: 24, target: 34962 },
      { buffer: 0, byteOffset: vertices.byteLength, byteLength: indices.byteLength, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertices.length / 6, type: "VEC3", min, max },
      { bufferView: 0, byteOffset: 12, componentType: 5126, count: vertices.length / 6, type: "VEC3" },
      { bufferView: 1, componentType: 5125, count: indices.length, type: "SCALAR" },
    ],
  }));
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const bin = 20 + jsonLength;
  const glb = Buffer.allocUnsafe(bin + 8 + binLength);
  glb.write("glTF", 0, "ascii");
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(jsonLength, 12);
  glb.write("JSON", 16, "ascii");
  json.copy(glb, 20);
  glb.fill(0x20, 20 + json.length, bin);
  glb.writeUInt32LE(binLength, bin);
  glb.write("BIN\0", bin + 4, "ascii");
  glb.set(new Uint8Array(vertices.buffer, vertices.byteOffset, vertices.byteLength), bin + 8);
  glb.set(new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength), bin + 8 + vertices.byteLength);
  return glb;
}

export async function f1CarGlb(erpPath: string): Promise<Uint8Array> {
  const archive = await openF1Erp(erpPath);
  try {
    const [{ parts, center }, { uris, indexUri, draws }] = await Promise.all([
      resource(archive, `${car}?render`, "ModelProxyRes").then(readBindPose),
      resource(archive, `${car}?lod=1&mesh`, "GfxMeshRes").then(readDraws),
    ]);
    const readBuffer = (name: string) => resource(archive, name, "GfxBufferRes", 1);
    const indexData = await readBuffer(indexUri);
    requireLayout(indexData.length % 2 === 0 && draws.every(draw => draw.first + draw.count <= indexData.length / 2));
    const streams = new Map<number, Promise<{
      positions: Buffer; normals: DataView; skin: Buffer; skinStride: number; remap: Uint32Array;
    }>>();
    for (const { stream, skin, skinStride } of draws) {
      if (streams.has(stream)) continue;
      streams.set(stream, Promise.all([readBuffer(uris[stream]!), readBuffer(uris[stream + 1]!), readBuffer(uris[skin]!)]).then(
        ([positions, normals, skin]) => {
          const count = positions.length / positionStride;
          requireLayout(Number.isInteger(count) && normals.length === count * normalStride && skin.length === count * skinStride);
          return { positions, normals: new DataView(normals.buffer, normals.byteOffset, normals.byteLength), skin, skinStride, remap: new Uint32Array(count) };
        },
      ));
    }
    await Promise.all(streams.values());
    const indices = new Uint32Array(draws.reduce((total, draw) => total + draw.count, 0));
    let vertexCount = 0, written = 0;
    for (const { stream, base, first, count, skinStride } of draws) {
      const { remap, skin } = (await streams.get(stream))!;
      function kept(vertex: number) {
        requireLayout(vertex >= 0 && vertex < remap.length);
        const part = parts[skin.readUInt16LE(vertex * skinStride)];
        requireLayout(part);
        if (part.replaced) return false;
        requireLayout(part.rootAttached);
        return true;
      }
      // Triangle lists use a shared uint16 index buffer and a per-draw base vertex.
      for (let at = first * 2; at < (first + count) * 2; at += 6) {
        const a = base + indexData.readUInt16LE(at);
        const b = base + indexData.readUInt16LE(at + 2);
        const c = base + indexData.readUInt16LE(at + 4);
        if (!kept(a) || !kept(b) || !kept(c)) continue;
        indices[written++] = (remap[a] ||= ++vertexCount) - 1;
        indices[written++] = (remap[b] ||= ++vertexCount) - 1;
        indices[written++] = (remap[c] ||= ++vertexCount) - 1;
      }
    }
    requireLayout(written > 0);
    const vertices = new Float32Array(6 * vertexCount);
    const min: Point = [Infinity, Infinity, Infinity], max: Point = [-Infinity, -Infinity, -Infinity];
    for (const pending of streams.values()) {
      const { positions, normals, skin, skinStride, remap } = await pending;
      for (let vertex = 0; vertex < remap.length; vertex++) {
        const id = remap[vertex]!;
        if (!id) continue;
        const { position: [x, y, z] } = parts[skin.readUInt16LE(vertex * skinStride)]!;
        const target = 6 * (id - 1), source = vertex * positionStride, normal = vertex * normalStride;
        // EGO stores +Z forward, +Y up, +X left. Replay uses +X forward, +Y up, +Z right.
        vertices[target] = positions.readFloatLE(source + 8) + z - center[2];
        vertices[target + 1] = positions.readFloatLE(source + 4) + y - center[1];
        vertices[target + 2] = center[0] - positions.readFloatLE(source) - x;
        const nx = normals.getFloat16(normal + 4, true), ny = normals.getFloat16(normal + 2, true), nz = -normals.getFloat16(normal, true);
        const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
        requireLayout(length > 0 && Number.isFinite(length));
        vertices[target + 3] = nx / length;
        vertices[target + 4] = ny / length;
        vertices[target + 5] = nz / length;
        for (let axis = 0; axis < 3; axis++) {
          const value = vertices[target + axis]!;
          requireLayout(Number.isFinite(value));
          min[axis] = Math.min(min[axis]!, value);
          max[axis] = Math.max(max[axis]!, value);
        }
      }
    }
    return packGlb(vertices, indices.subarray(0, written), min, max);
  } finally {
    await archive.close();
  }
}
