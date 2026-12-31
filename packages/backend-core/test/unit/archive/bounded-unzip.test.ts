import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import {
  assertArchiveUploadSize,
  createZip,
  unzipBounded,
  type ZipExtractionLimits,
} from "@raceiq/backend-core/archive/bounded-unzip";
import { decompressIfGzipSync } from "@raceiq/capture-formats/session/framing";

const limits: ZipExtractionLimits = {
  maxArchiveBytes: 1024,
  maxEntries: 2,
  maxEntryBytes: 32,
  maxTotalBytes: 48,
};

describe("bounded ZIP extraction", () => {
  test("rejects oversized compressed uploads before decoding", () => {
    expect(() => assertArchiveUploadSize(512 * 1024 * 1024 + 1)).toThrow(
      "512 MiB upload limit",
    );
  });

  test("rejects a compressed entry whose declared output is too large", async () => {
    const zip = await createZip({ "large.ld": new Uint8Array(33) });

    await expect(unzipBounded(zip, limits)).rejects.toThrow(
      "exceeds the uncompressed size limit",
    );
  });

  test("rejects gzip output beyond the capture limit", () => {
    const gzip = gzipSync(Buffer.alloc(33));

    expect(() => decompressIfGzipSync(gzip, 32)).toThrow();
  });

  test("rejects aggregate output and entry-count bombs", async () => {
    const aggregate = await createZip({
      "one.ld": new Uint8Array(25),
      "two.ldx": new Uint8Array(25),
    });
    await expect(unzipBounded(aggregate, limits)).rejects.toThrow(
      "total uncompressed size limit",
    );

    const tooMany = await createZip({
      one: new Uint8Array(1),
      two: new Uint8Array(1),
      three: new Uint8Array(1),
    });
    await expect(unzipBounded(tooMany, limits)).rejects.toThrow("2-entry limit");
  });

  test("rejects cut-off and damaged archives", async () => {
    const zip = await createZip({ "session.ld": new Uint8Array([1, 2, 3]) });
    await expect(unzipBounded(zip.subarray(0, -1), limits)).rejects.toThrow("missing its central directory");

    const damaged = Buffer.from(zip);
    damaged.fill(0, damaged.indexOf("PK\x01\x02", 0, "latin1"), damaged.indexOf("PK\x01\x02", 0, "latin1") + 4);
    await expect(unzipBounded(damaged, limits)).rejects.toThrow("central directory is invalid");
  });

  test("strict entry names reject paths outside the archive and duplicates", async () => {
    const strict = { ...limits, strictEntryNames: true };
    const zip = await createZip({ "aa/x.ld": new Uint8Array([1]), "bb/x.ld": new Uint8Array([2]) });
    expect(Object.keys(await unzipBounded(zip, strict))).toEqual(["aa/x.ld", "bb/x.ld"]);

    const renamed = (from: string, to: string) => Buffer.from(Buffer.from(zip).toString("latin1").replaceAll(from, to), "latin1");
    await expect(unzipBounded(renamed("aa/x.ld", "../x.ld"), strict)).rejects.toThrow("ZIP entry path is unsafe");
    await expect(unzipBounded(renamed("bb/x.ld", "aa/x.ld"), strict)).rejects.toThrow('"aa/x.ld" is duplicated');
  });

  test("extracts archives inside every bound", async () => {
    const zip = await createZip({
      "session.ld": new Uint8Array([1, 2, 3]),
      "session.ldx": new Uint8Array([4, 5]),
    });

    expect(Object.keys(await unzipBounded(zip, limits))).toEqual([
      "session.ld",
      "session.ldx",
    ]);
  });
});
