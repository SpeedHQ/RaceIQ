import { expect, test } from "bun:test";
import { closeSync, ftruncateSync, mkdtempSync, openSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { meshBounds, readMeshMetadata, treeMeshBounds } from "../../server/evo-scene/mesh";
import { block, fields } from "../../server/evo-scene/scene-wire";
import { FLAG_XOR_CIPHER, Kspkg, kspkgPathHash } from "../../server/kspkg";

function varint(value: number): number[] {
  const bytes: number[] = [];
  while (value >= 128) {
    bytes.push((value & 127) | 128);
    value >>>= 7;
  }
  return [...bytes, value];
}

function message(field: number, ...parts: (Buffer | string)[]): Buffer {
  const payload = Buffer.concat(parts.map(part => typeof part === "string" ? Buffer.from(part) : part));
  return Buffer.concat([Buffer.from([...varint(field * 8 + 2), ...varint(payload.length)]), payload]);
}

function point(field: number, x: number): Buffer {
  const bytes = Buffer.alloc(5);
  bytes[0] = 13;
  bytes.writeFloatLE(x, 1);
  return message(field, bytes);
}

const vertices = Buffer.alloc(64 * 1024, 0xfa);
function mesh(indexLengths: number[]): Buffer {
  return Buffer.concat([
    point(6, -1),
    ...indexLengths.map((size, i) => message(5,
      message(5, vertices),
      message(11, Buffer.alloc(size, 1)),
      message(11, Buffer.from([1])),
      ...(i === 0 ? [
        message(4, message(1, "ignored"), message(4, "asph.material"), message(4, "wrong.material")),
        message(4, message(4, "grandstand.material")),
      ] : []),
      point(17, -2 - i),
      point(18, 2 + i),
    )),
    point(7, 1),
  ]);
}

function openEncryptedMesh(path: string, meshBytes: Buffer): Kspkg {
  const key = [0xc1, 0x35, 0x11, 0x7d, 0xa9, 0x21, 0x97, 0x9f];
  const encrypt = (data: Buffer) => data.map((byte, i) => byte ^ key[i % key.length]!);
  const entryOffset = 3;
  const tableOffset = entryOffset + meshBytes.length;
  const tableStart = Buffer.alloc(0x200);
  const entryName = "sample.mesh";
  tableStart.write(entryName, "ascii");
  tableStart.writeInt16LE(FLAG_XOR_CIPHER, 0xe4);
  tableStart.writeInt16LE(entryName.length, 0xe6);
  tableStart.writeBigUInt64LE(kspkgPathHash(entryName), 0xe8);
  tableStart.writeBigInt64LE(BigInt(meshBytes.length), 0xf0);
  tableStart.writeBigInt64LE(BigInt(entryOffset), 0xf8);
  const file = openSync(path, "w");
  try {
    ftruncateSync(file, tableOffset + 0x2_000_000);
    writeSync(file, encrypt(meshBytes), 0, meshBytes.length, entryOffset);
    writeSync(file, encrypt(tableStart), 0, tableStart.length, tableOffset);
  } finally {
    closeSync(file);
  }
  return Kspkg.open(path);
}

test("sparse archive ranges skip geometry and preserve mesh index decisions", () => {
  const source = mesh([301, 0, 300, 1, 1]);
  const dir = mkdtempSync(join(tmpdir(), "evo-mesh-metadata-"));
  try {
    const archive = openEncryptedMesh(join(dir, "content.kspkg"), source);
    try {
      const entry = archive.find("sample.mesh")!;
      expect(archive.readRange(entry, 7, 17)).toEqual(source.subarray(7, 24));
      expect(archive.readRange(entry, entry.size, 0)).toHaveLength(0);
      expect(() => archive.readRange(entry, entry.size - 1, 2)).toThrow("kspkg range out of bounds");
      expect(() => archive.readRange(entry, -1, 1)).toThrow("kspkg range out of bounds");
      expect(() => archive.readRange(entry, 1.5, 1)).toThrow("kspkg range out of bounds");

      const ranges: [number, number][] = [];
      const sparse = readMeshMetadata(entry.size, (offset, length) => {
        ranges.push([offset, length]);
        return archive.readRange(entry, offset, length);
      });
      expect(ranges.reduce((total, [, length]) => total + length, 0)).toBeLessThan(1024);
      for (const payload of [vertices, Buffer.alloc(300, 1)]) {
        for (let start = source.indexOf(payload); start !== -1; start = source.indexOf(payload, start + payload.length)) {
          expect(ranges.some(([offset, length]) => offset < start + payload.length && offset + length > start + 64)).toBe(false);
        }
      }
      const sections = [...fields(block(sparse, 5)!, 2, 4)];
      expect(sections.map(([, section]) => block(section, 4)?.toString()))
        .toEqual(["asph.material", "grandstand.material"]);
      expect(meshBounds(sparse)).toEqual([-2, 0, 0, 2, 0, 0]);
      expect(treeMeshBounds(sparse)).toEqual([-4, 0, 0, 4, 0, 0]);
      expect(treeMeshBounds(sparse)).toEqual(treeMeshBounds(source));
      const lods = [...fields(sparse, 2, 5)];
      expect(lods).toHaveLength(3);
      expect(block(lods[2]![1], 11)).toEqual(Buffer.alloc(300));
    } finally {
      archive.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sparse metadata ignores shadow-only tree LODs and rejects truncated nested fields", () => {
  const source = mesh([301, 0, 301, 0, 1]);
  const sparse = readMeshMetadata(source.length, (offset, length) => source.subarray(offset, offset + length));
  expect(treeMeshBounds(sparse)).toBeUndefined();
  expect(meshBounds(sparse)).toEqual(meshBounds(source));

  const truncated = Buffer.from([42, 2, 42, 1, 0]);
  expect(() => readMeshMetadata(truncated.length, (offset, length) => truncated.subarray(offset, offset + length)))
    .toThrow("Truncated EVO mesh field");
});
