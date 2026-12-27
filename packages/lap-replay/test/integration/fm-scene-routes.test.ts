import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fmSceneRoutes } from "../../server/fm-scene-routes";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { sceneWorkerJobs } from "../../server/scene-worker-jobs";

beforeAll(() => runWorkerJobsInline(sceneWorkerJobs));
afterAll(() => runWorkerJobsInline(null));

function writeReversedTag(buffer: Buffer, offset: number, tag: string): void {
  for (let i = 0; i < 4; i++) buffer[offset + i] = tag.charCodeAt(3 - i);
}

interface BurgChunkFixture {
  tag: string;
  meta?: Buffer;
  data: Buffer;
}

function buildBurg(chunks: BurgChunkFixture[]): Buffer {
  const tableEnd = 20 + chunks.length * 24;
  let cursor = tableEnd;
  const metaOffsets = chunks.map(chunk => {
    if (!chunk.meta) return 0;
    const offset = cursor;
    cursor += chunk.meta.length;
    return offset;
  });
  const dataOffsets = chunks.map(chunk => {
    const offset = cursor;
    cursor += chunk.data.length;
    return offset;
  });
  const out = Buffer.alloc(cursor);
  out.write("burG", 0, "latin1");
  out.writeUInt32LE(0x101, 4);
  out.writeUInt32LE(cursor, 12);
  out.writeUInt32LE(chunks.length, 16);
  let metaCursor = tableEnd;
  for (const chunk of chunks) {
    if (!chunk.meta) continue;
    chunk.meta.copy(out, metaCursor);
    metaCursor += chunk.meta.length;
  }
  let dataCursor = metaCursor;
  for (const chunk of chunks) {
    chunk.data.copy(out, dataCursor);
    dataCursor += chunk.data.length;
  }
  chunks.forEach((chunk, i) => {
    const p = 20 + i * 24;
    writeReversedTag(out, p, chunk.tag);
    out.writeUInt32LE(1, p + 4);
    out.writeUInt32LE(metaOffsets[i]!, p + 8);
    out.writeUInt32LE(dataOffsets[i]!, p + 12);
    out.writeUInt32LE(chunk.data.length, p + 16);
    out.writeUInt32LE(chunk.data.length, p + 20);
  });
  return out;
}

function nameRecord(name: string): Buffer {
  const encoded = Buffer.from(name, "latin1");
  const record = Buffer.alloc(16 + encoded.length);
  writeReversedTag(record, 0, "Name");
  record.writeUInt16LE(encoded.length + 8, 14);
  encoded.copy(record, 16);
  return record;
}

function meshRecord(materialIndex: number, lodMask: number, lod: number, indexStart: number, indexCount: number): Buffer {
  const record = Buffer.alloc(49);
  record.writeUInt16LE(materialIndex, 0);
  record.writeUInt16LE(lodMask, 4);
  record.writeUInt8(lod, 6);
  record.writeUInt32LE(indexStart, 25);
  record.writeUInt32LE(indexCount, 33);
  return record;
}

function modelbinFixture(): Buffer {
  const bbox = Buffer.alloc(40);
  writeReversedTag(bbox, 0, "BBox");
  bbox.writeUInt16LE(16, 6);
  [0, 0, 0].forEach((value, i) => bbox.writeFloatLE(value, 16 + i * 4));
  [10, 20, 30].forEach((value, i) => bbox.writeFloatLE(value, 28 + i * 4));
  const rawVertices: [number, number, number][] = [
    [0, 0, 0],
    [32767, 32767, 32767],
    [-32767, -32767, -32767],
    [32767, -32767, 0],
  ];
  const verb = Buffer.alloc(16 + rawVertices.length * 8);
  verb.writeUInt32LE(rawVertices.length, 0);
  verb.writeUInt32LE(rawVertices.length * 8, 4);
  verb.writeUInt16LE(8, 8);
  verb.writeUInt16LE(1, 10);
  verb.writeUInt16LE(13, 12);
  rawVertices.forEach((vertex, i) => {
    const p = 16 + i * 8;
    vertex.forEach((raw, axis) => verb.writeInt16LE(raw, p + axis * 2));
    verb.writeInt16LE(0, p + 6);
  });
  const indices = [2, 0, 1, 3, 1, 2, 2, 1, 3];
  const indb = Buffer.alloc(16 + indices.length * 4);
  indb.writeUInt32LE(indices.length, 0);
  indb.writeUInt32LE(indices.length * 4, 4);
  indices.forEach((global, i) => indb.writeUInt32LE(global, 16 + i * 4));
  return buildBurg([
    { tag: "Modl", meta: bbox, data: Buffer.alloc(0) },
    { tag: "MatI", meta: nameRecord("road_test"), data: Buffer.alloc(0) },
    { tag: "MatI", meta: nameRecord("terrain_test"), data: Buffer.alloc(0) },
    { tag: "Mesh", meta: nameRecord("mesh_high"), data: meshRecord(0, 0x0003, 0, 0, 3) },
    { tag: "Mesh", meta: nameRecord("mesh_split"), data: meshRecord(1, 0xffff, 14, 3, 6) },
    { tag: "Mesh", meta: nameRecord("mesh_shadow"), data: meshRecord(0xffff, 0, 0, 0, 3) },
    { tag: "VerB", data: verb },
    { tag: "IndB", data: indb },
  ]);
}

function pvsFixture(): Uint8Array {
  const count = 12;
  const recordSize = 160;
  const out = Buffer.alloc(64 + count * recordSize);
  out.write("SVPF", 0, "latin1");
  out.writeUInt32LE(0x83, 4);
  const matrixBits = [0x3c00, 0x3800, 0xbc00, 0x4000, 0x0000, 0xb800, 0x0000, 0x0000, 0x3c00];
  for (let i = 0; i < count; i++) {
    const off = 64 + i * recordSize;
    out.writeUInt32LE(i, off + 8);
    out.writeFloatLE(10 + i, off + 22);
    out.writeFloatLE(20 + i, off + 26);
    out.writeFloatLE(30 + i, off + 30);
    matrixBits.forEach((bits, j) => out.writeUInt16LE(bits, off + 34 + j * 2));
    out.writeUInt32LE(i === 0 ? 0xffffffff : i - 1, off + 72);
    out.writeUInt32LE(i === count - 1 ? 0xffffffff : i + 1, off + 76);
    out.writeUInt32LE(0x01020304, off + 123);
    out.writeUInt16LE(0x0506, off + 127);
    out.writeUInt16LE(0x0708, off + 129);
    [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10].forEach((value, j) => {
      out[off + 131 + j] = value;
    });
  }
  return new Uint8Array(out);
}

const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[i] = c >>> 0;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipFixtureMember {
  name: string;
  payload: Uint8Array;
}

function zipFixture(members: ZipFixtureMember[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const member of members) {
    const name = Buffer.from(member.name, "utf8");
    const payload = Buffer.from(member.payload);
    const local = Buffer.alloc(30 + name.length + payload.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(payload), 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(payload.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    payload.copy(local, 30 + name.length);
    locals.push(local);
    const entry = Buffer.alloc(46 + name.length);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(crc32(payload), 16);
    entry.writeUInt32LE(payload.length, 20);
    entry.writeUInt32LE(payload.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    name.copy(entry, 46);
    central.push(entry);
    offset += local.length;
  }
  const localBlock = Buffer.concat(locals);
  const centralBlock = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(members.length, 8);
  eocd.writeUInt16LE(members.length, 10);
  eocd.writeUInt32LE(centralBlock.length, 12);
  eocd.writeUInt32LE(localBlock.length, 16);
  return Buffer.concat([localBlock, centralBlock, eocd]);
}

function installFixture(root: string, ordinal: number, venue: string) {
  const tracks = join(root, "media", "pcfamily", "tracks");
  const venueDir = join(tracks, venue);
  mkdirSync(venueDir, { recursive: true });
  mkdirSync(join(root, "media", "base", "ai"), { recursive: true });
  writeFileSync(join(root, "media", "base", "ai", "tracks.zip"), zipFixture([{
    name: `${venue}/ribbon_00/difficulty/track_${ordinal}_test.xml`,
    payload: Buffer.from("<track />"),
  }]));
  writeFileSync(join(venueDir, "ribbon_00.zip"), zipFixture([{
    name: `${venue}_00_HighPC.pvs`,
    payload: pvsFixture(),
  }]));
  const manifest = `<?xml version="1.0" encoding="utf-8"?>
<AssetManifest Version="4">
  <Model Name="fixtureout.00001.modelbin">
    <Mesh Name="mesh_high_LOD0" Source="a.max" />
    <Instance Id="01020304-0506-0708-090a-0b0c0d0e0f10">
      <Ribbon Id="0" Index="0" />
    </Instance>
  </Model>
</AssetManifest>`;
  writeFileSync(join(venueDir, "bin.zip"), zipFixture([
    { name: "AssetManifest.xml", payload: Buffer.from(manifest) },
    { name: "Fixtureout.00001.modelbin", payload: modelbinFixture() },
  ]));
}

async function withInstall(root: string, check: () => Promise<void>) {
  const previous = process.env.FM_2023_DIR;
  try {
    process.env.FM_2023_DIR = root;
    await check();
  } finally {
    if (previous === undefined) delete process.env.FM_2023_DIR;
    else process.env.FM_2023_DIR = previous;
  }
}

const venue = (query: string) => fmSceneRoutes.request(`/api/replay/fm-scene/venue?${query}`);
const car = (query: string) => fmSceneRoutes.request(`/api/replay/fm-scene/car.glb?${query}`);

test("missing install, bad ordinals, and unknown layouts are distinct", async () => {
  const root = mkdtempSync(join(tmpdir(), "raceiq-fm-routes-"));
  try {
    await withInstall(root, async () => {
      expect((await venue("trackId=67")).status).toBe(503);
      const optionalCar = await car("carId=1");
      expect(optionalCar.status).toBe(204);
      expect(await optionalCar.text()).toBe("");
      expect((await venue("trackId=67&trackId=68")).status).toBe(400);
      expect((await venue("trackId=067")).status).toBe(400);
      expect((await venue("trackId=../x")).status).toBe(400);
      expect((await venue("")).status).toBe(400);
      expect((await car("")).status).toBe(400);
      expect((await car("carId=0")).status).toBe(400);
      expect((await car("carId=1&carId=2")).status).toBe(400);
      mkdirSync(join(root, "media", "pcfamily", "tracks"), { recursive: true });
      expect((await venue("trackId=67")).status).toBe(404);
      expect((await car("carId=1")).status).toBe(404);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("serves venue resources and retires a token when the installation changes", async () => {
  const first = mkdtempSync(join(tmpdir(), "raceiq-fm-routes-"));
  const second = mkdtempSync(join(tmpdir(), "raceiq-fm-routes-"));
  const empty = mkdtempSync(join(tmpdir(), "raceiq-fm-routes-"));
  try {
    installFixture(first, 500, "fixture");
    installFixture(second, 500, "fixture");
    await withInstall(first, async () => {
      expect((await car("carId=abc")).status).toBe(400);
      const response = await venue("trackId=500");
      expect(response.status).toBe(200);
      const directory = await response.json() as {
        cellSize: number;
        cells: string[];
        cellBounds: Record<string, number[]>;
        meshCount: number;
        placements: number;
        roadBounds: number[];
        resourceBase: string;
      };
      expect(directory.cellSize).toBe(64);
      expect(directory.meshCount).toBe(2);
      expect(directory.cells[0]).toBe("base");
      expect(directory.cells.length).toBeGreaterThan(1);
      expect(directory.cells.every(id => id === "base" || directory.cellBounds[id]?.length === 6)).toBe(true);
      expect(directory.roadBounds.every(Number.isFinite)).toBe(true);
      const resourceBase = directory.resourceBase;
      expect((await fmSceneRoutes.request(`${resourceBase}/cell/invalid`)).status).toBe(400);
      expect((await fmSceneRoutes.request(`${resourceBase}/cell/99,99`)).status).toBe(404);
      expect((await fmSceneRoutes.request(`${resourceBase}/mesh/abc`)).status).toBe(400);
      expect((await fmSceneRoutes.request(`${resourceBase}/mesh/99`)).status).toBe(404);
      expect((await fmSceneRoutes.request(`${resourceBase}/texture/0`)).status).toBe(400);
      expect((await fmSceneRoutes.request(`${resourceBase}/material/99`)).status).toBe(404);
      expect((await fmSceneRoutes.request(`${resourceBase}/cell/base`)).status).toBe(200);
      for (const cell of directory.cells.filter(id => id !== "base")) {
        expect((await fmSceneRoutes.request(`${resourceBase}/cell/${cell}`)).status).toBe(200);
      }
      expect((await fmSceneRoutes.request(`${resourceBase}/material/0`)).status).toBe(200);
      const meshResponse = await fmSceneRoutes.request(`${resourceBase}/mesh/0`);
      expect(meshResponse.status).toBe(200);
      const meshBytes = new Uint8Array(await meshResponse.arrayBuffer());
      const headerLength = new DataView(meshBytes.buffer).getUint32(0, true);
      const header = JSON.parse(new TextDecoder().decode(meshBytes.subarray(4, 4 + headerLength))) as {
        indexBytes: number;
        groups: { material: number; count: number }[];
      };
      expect(header.indexBytes).toBe(2);
      expect(header.groups[0]?.count).toBeGreaterThan(0);
      expect((await fmSceneRoutes.request("/api/replay/fm-scene/resources/not-a-token/cell/base")).status).toBe(400);
      const unknown = await fmSceneRoutes.request("/api/replay/fm-scene/resources/12345678-1234-4123-8123-123456789abc/cell/base");
      expect(unknown.status).toBe(404);

      process.env.FM_2023_DIR = empty;
      const retired = await fmSceneRoutes.request(`${resourceBase}/cell/base`);
      expect(retired.status).toBe(404);
      expect((await venue("trackId=500")).status).toBe(503);

      process.env.FM_2023_DIR = second;
      const fresh = await venue("trackId=500");
      expect(fresh.status).toBe(200);
      const freshDirectory = await fresh.json() as { resourceBase: string };
      expect(freshDirectory.resourceBase).not.toBe(resourceBase);
      expect((await fmSceneRoutes.request(`${resourceBase}/mesh/0`)).status).toBe(404);
      expect((await fmSceneRoutes.request(`${freshDirectory.resourceBase}/mesh/0`)).status).toBe(200);
    });
  } finally {
    rmSync(first, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
    rmSync(empty, { recursive: true, force: true });
  }
});
