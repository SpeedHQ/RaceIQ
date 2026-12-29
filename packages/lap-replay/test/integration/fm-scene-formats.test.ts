import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FmArchive, FmDedupe } from "../../server/fm-scene/index";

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
