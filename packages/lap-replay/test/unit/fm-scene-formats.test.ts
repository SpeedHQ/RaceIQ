import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decodeModelbin,
  decodePvs,
  FmArchive,
  FmDedupe,
  lzxDecompress,
  scanAssetManifest,
} from "../../server/fm-scene/index";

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
    out.writeUInt32LE(metaOffsets[i], p + 8);
    out.writeUInt32LE(dataOffsets[i], p + 12);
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

function materialRecord(name: string, slot: number): Buffer {
  const slotBytes = Buffer.alloc(4);
  slotBytes.writeUInt32LE(slot, 0);
  return Buffer.concat([nameRecord(name), slotBytes]);
}

function buildModelbinFixture(bboxHeaderSize = 16, materialSlots?: [number, number]): Buffer {
  const bbox = Buffer.alloc(bboxHeaderSize + 24);
  writeReversedTag(bbox, 0, "BBox");
  bbox.writeUInt16LE(bboxHeaderSize, 6);
  [0, 0, 0].forEach((value, i) => bbox.writeFloatLE(value, bboxHeaderSize + i * 4));
  [10, 20, 30].forEach((value, i) => bbox.writeFloatLE(value, bboxHeaderSize + 12 + i * 4));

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
    { tag: "MatI", meta: materialSlots ? materialRecord("road_test", materialSlots[0]) : nameRecord("road_test"), data: Buffer.alloc(0) },
    { tag: "MatI", meta: materialSlots ? materialRecord("terrain_test", materialSlots[1]) : nameRecord("terrain_test"), data: Buffer.alloc(0) },
    { tag: "Mesh", meta: nameRecord("mesh_high"), data: meshRecord(0, 0x0003, 0, 0, 3) },
    { tag: "Mesh", meta: nameRecord("mesh_split"), data: meshRecord(1, 0xffff, 14, 3, 6) },
    { tag: "Mesh", meta: nameRecord("mesh_shadow"), data: meshRecord(0xffff, 0, 0, 0, 3) },
    { tag: "VerB", data: verb },
    { tag: "IndB", data: indb },
  ]);
}

test("decodeModelbin returns materials, bbox and every non-shadow mesh with LOD metadata", () => {
  const model = decodeModelbin(buildModelbinFixture());
  expect(model.bbox.min).toEqual([0, 0, 0]);
  expect(model.bbox.max).toEqual([10, 20, 30]);
  expect(model.materials).toEqual(["road_test", "terrain_test"]);
  expect(model.meshes).toHaveLength(2);

  const [high, split] = model.meshes;
  expect(high.name).toBe("mesh_high");
  expect(high.lod).toBe(0);
  expect(high.lodMask).toBe(0x0003);
  expect(high.material).toBe("road_test");
  expect(Array.from(high.positions)).toEqual([0, 0, 0, 5, 10, 15, 10, 20, 30]);
  expect(Array.from(high.indices)).toEqual([0, 1, 2]);

  expect(split.name).toBe("mesh_split");
  expect(split.lod).toBe(14);
  expect(split.lodMask).toBe(0xffff);
  expect(split.material).toBe("terrain_test");
  expect(Array.from(split.positions)).toEqual([10, 0, 15, 10, 20, 30, 0, 0, 0]);
  expect(Array.from(split.indices)).toEqual([0, 1, 2, 2, 1, 0]);
});

test("decodeModelbin resolves mesh materials by the slot stored after each MatI name, not chunk order", () => {
  const model = decodeModelbin(buildModelbinFixture(16, [1, 0]));
  expect(model.materials).toEqual(["terrain_test", "road_test"]);
  expect(model.meshes.map(mesh => [mesh.name, mesh.material])).toEqual([
    ["mesh_high", "terrain_test"],
    ["mesh_split", "road_test"],
  ]);
});

test("decodeModelbin reads BBox floats at the header-declared offset", () => {
  for (const headerSize of [8, 16]) {
    const model = decodeModelbin(buildModelbinFixture(headerSize));
    expect(model.bbox.min).toEqual([0, 0, 0]);
    expect(model.bbox.max).toEqual([10, 20, 30]);
  }
});

function buildPvsFixture(version: 0x83 | 0x84, count = 12, tableOffset = 64): Uint8Array {
  const recordSize = version === 0x84 ? 164 : 160;
  const out = Buffer.alloc(tableOffset + count * recordSize);
  out.write("SVPF", 0, "latin1");
  out.writeUInt32LE(version, 4);
  const matrixBits = [0x3c00, 0x3800, 0xbc00, 0x4000, 0x0000, 0xb800, 0x0000, 0x0000, 0x3c00];
  for (let i = 0; i < count; i++) {
    const off = tableOffset + i * recordSize;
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
    [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10].forEach((value, j) => out[off + 131 + j] = value);
    if (version === 0x84) out.writeUInt16LE(0x1234, off + 160);
  }
  return new Uint8Array(out);
}

for (const version of [0x83, 0x84] as const) {
  test(`decodePvs reads v0x${version.toString(16)} placement records`, () => {
    const pvs = decodePvs(buildPvsFixture(version));
    expect(pvs.version).toBe(version);
    expect(pvs.recordSize).toBe(version === 0x84 ? 164 : 160);
    expect(pvs.recordOffset).toBe(64);
    expect(pvs.records).toHaveLength(12);

    const first = pvs.records[0];
    expect(first.index).toBe(0);
    expect(first.guid).toBe("01020304-0506-0708-090a-0b0c0d0e0f10");
    expect(first.position).toEqual([10, 20, 30]);
    expect(Array.from(first.matrix3)).toEqual([1, 0.5, -1, 2, 0, -0.5, 0, 0, 1]);
    expect(first.prev).toBe(0xffffffff);
    expect(first.next).toBe(1);

    const last = pvs.records[11];
    expect(last.index).toBe(11);
    expect(last.position).toEqual([21, 31, 41]);
    expect(last.prev).toBe(10);
    expect(last.next).toBe(0xffffffff);
  });
}

function buildUncompressedLzxFixture(raw: Uint8Array): Uint8Array {
  const bits = `0${(3).toString(2).padStart(3, "0")}${raw.length.toString(2).padStart(24, "0")}`.padEnd(32, "0");
  const payload = Buffer.alloc(16 + raw.length);
  payload.writeUInt16LE(parseInt(bits.slice(0, 16), 2), 0);
  payload.writeUInt16LE(parseInt(bits.slice(16, 32), 2), 2);
  payload.set(raw, 16);
  const framed = Buffer.alloc(2 + payload.length + 2);
  framed.writeUInt16BE(payload.length, 0);
  payload.copy(framed, 2);
  return new Uint8Array(framed);
}

test("lzxDecompress handles chunk framing and an uncompressed block", () => {
  const raw = Uint8Array.from([1, 2, 3, 4, 5, 6, 7]);
  const decoded = lzxDecompress(buildUncompressedLzxFixture(raw), raw.length);
  expect(Array.from(decoded)).toEqual(Array.from(raw));
});

function crc32(bytes: Uint8Array): number {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipFixtureMember {
  name: string;
  localPayload: Uint8Array;
  centralMethod?: number;
  centralCrc?: number;
  centralCompressedSize?: number;
  centralUncompressedSize?: number;
  centralExtra?: Uint8Array;
  centralLocalOffset?: number;
}

function buildZipFixture(members: ZipFixtureMember[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const member of members) {
    const name = Buffer.from(member.name, "utf8");
    const payload = Buffer.from(member.localPayload);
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

    const extra = Buffer.from(member.centralExtra ?? new Uint8Array(0));
    const entry = Buffer.alloc(46 + name.length + extra.length);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(member.centralMethod ?? 0, 10);
    entry.writeUInt32LE(member.centralCrc ?? crc32(payload), 16);
    entry.writeUInt32LE(member.centralCompressedSize ?? payload.length, 20);
    entry.writeUInt32LE(member.centralUncompressedSize ?? payload.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt16LE(extra.length, 30);
    entry.writeUInt32LE(member.centralLocalOffset ?? offset, 42);
    name.copy(entry, 46);
    extra.copy(entry, 46 + name.length);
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

function stubExtra(): Buffer {
  const extra = Buffer.alloc(4 + 8);
  extra.writeUInt16LE(0xc0e3, 0);
  extra.writeUInt16LE(8, 2);
  return extra;
}

test("FmArchive reads stored members and resolves stubs through FmDedupe", () => {
  const root = mkdtempSync(join(tmpdir(), "raceiq-fm-formats-"));
  try {
    const hello = Buffer.from("hello");
    const stubData = Buffer.from("stub-data");
    const stubBytes = stubData;
    const stubCrc = crc32(stubBytes);
    const stubLocal = Buffer.alloc(stubBytes.length);
    stubLocal.writeUInt32LE(0x04034b50, 0);
    stubLocal.set(stubBytes.subarray(4), 4);

    const archiveBytes = buildZipFixture([
      { name: "hello.txt", localPayload: hello },
      {
        name: "stub.bin",
        localPayload: stubLocal,
        centralMethod: 21,
        centralCrc: stubCrc,
        centralCompressedSize: stubBytes.length,
        centralUncompressedSize: stubBytes.length,
        centralExtra: stubExtra(),
      },
      {
        name: "missing.bin",
        localPayload: stubLocal,
        centralMethod: 21,
        centralCrc: stubCrc,
        centralCompressedSize: stubBytes.length,
        centralUncompressedSize: stubBytes.length,
      },
    ]);
    const dedupeBytes = buildZipFixture([{ name: "blob", localPayload: stubBytes }]);
    const archivePath = join(root, "archive.zip");
    const dedupePath = join(root, "dedupe.zip");
    writeFileSync(archivePath, archiveBytes);
    writeFileSync(dedupePath, dedupeBytes);

    const dedupe = FmDedupe.open(dedupePath);
    const archive = FmArchive.open(archivePath, { dedupe });
    expect([...archive.entries().keys()]).toEqual(["hello.txt", "stub.bin", "missing.bin"]);
    expect(archive.entry("hello.txt")?.stub).toBe(false);
    expect(archive.entry("stub.bin")?.stub).toBe(true);
    expect(new TextDecoder().decode(archive.read("hello.txt"))).toBe("hello");
    expect(new TextDecoder().decode(archive.read("stub.bin"))).toBe("stub-data");
    expect(new TextDecoder().decode(archive.read("missing.bin"))).toBe("stub-data");
    expect(() => archive.read("absent.bin")).toThrow();
    archive.close();
    expect(() => archive.read("hello.txt")).toThrow();
    dedupe.close();
    expect(() => dedupe.resolve(stubCrc, stubBytes.length, stubBytes.length)).toThrow();

    const dedupeAgain = FmDedupe.open(dedupePath);
    const withoutDedupe = FmArchive.open(archivePath);
    expect(new TextDecoder().decode(withoutDedupe.read("stub.bin", dedupeAgain))).toBe("stub-data");
    expect(() => withoutDedupe.read("stub.bin")).toThrow();
    withoutDedupe.close();
    dedupeAgain.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("scanAssetManifest extracts one ribbon's model names, GUIDs and LODs", () => {
  const xml = `\ufeff<?xml version="1.0" encoding="utf-8"?>
<AssetManifest Version="4">
  <Model Name="model.a.modelbin">
    <Mesh Name="MESH_A_LOD0TM|MESH_A_LOD0" Source="a.max" />
    <Instance Id="ABCDEF01-2345-6789-ABCD-EF0123456789">
      <Ribbon Id="0" Index="0" />
      <Ribbon Id="1" Index="0" />
    </Instance>
  </Model>
  <Model Name="model.b.modelbin">
    <Mesh Name="MESH_B_LOD2" Source="b.max" />
    <Instance Id="11111111-2222-3333-4444-555555555555">
      <Ribbon Id="0" Index="1" />
      <Ribbon Id="1" Index="1" />
    </Instance>
  </Model>
  <Model Name="model.c.modelbin">
    <Mesh Name="NO_LOD_SUFFIX" Source="c.max" />
    <Instance Id="99999999-8888-7777-6666-555555555555">
      <Ribbon Id="0" Index="2" />
    </Instance>
  </Model>
</AssetManifest>`;
  const ribbon0 = scanAssetManifest(Buffer.from(xml, "utf8"), 0);
  expect(ribbon0.models.size).toBe(3);
  expect(ribbon0.models.get(0)).toBe("model.a.modelbin");
  expect(ribbon0.models.get(1)).toBe("model.b.modelbin");
  expect(ribbon0.models.get(2)).toBe("model.c.modelbin");
  expect(ribbon0.guids.get(0)).toBe("abcdef01-2345-6789-abcd-ef0123456789");
  expect(ribbon0.lods.get(0)).toBe(0);
  expect(ribbon0.lods.get(1)).toBe(2);
  expect(ribbon0.lods.get(2)).toBeNull();
  expect(ribbon0.guids.size).toBe(3);
  expect(ribbon0.lods.size).toBe(3);

  const ribbon1 = scanAssetManifest(Buffer.from(xml, "utf8"), 1);
  expect([...ribbon1.models.keys()]).toEqual([0, 1]);
  expect(ribbon1.models.get(1)).toBe("model.b.modelbin");
  expect(ribbon1.lods.get(1)).toBe(2);
});
