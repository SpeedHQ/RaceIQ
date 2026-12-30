import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { GRAPHICS_EVO } from "@raceiq/capture-formats/ac-evo/structs";
import { KUNOS_DUMP_FORMATS } from "@raceiq/capture-formats/kunos/dump";
import {
  IRACING_DUMP_HEADER_SIZE,
  IRACING_DUMP_MAGIC,
  IRACING_DUMP_VERSION,
  iterateIRacingRawRecords,
} from "@raceiq/capture-formats/iracing/dump-decoder";
import { createRecordingFixture } from "@raceiq/test-support/data/create-recording-fixture";
import { dumpSourceFrames, dumpSourceFramesAsync } from "@raceiq/test-support/data/dump-source-frames";
import { materializeRawFixture, publishSessionTestFixture } from "@raceiq/test-support/data/materialize-recording-fixtures";
import {
  readRecordingFixtureIndex,
  restoreRawRecordingFixture,
} from "@raceiq/test-support/data/recording-fixture";
import { recordingFixtureFrames } from "@raceiq/test-support/data/recording-fixture-frames";

const ROOT = resolve(import.meta.dir, "../../../../..");
const LEGACY_INDEX = resolve(ROOT, "packages/test-fixtures/artifacts/sessions/iracing-road-america-gt3/fixture.json");
const RAW_HEADER_RECORD_TYPE = 1;

let directory: string | null = null;
afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = null;
});

async function fixtureFrames(indexPath: string): Promise<Buffer[]> {
  const index = await readRecordingFixtureIndex(indexPath);
  const frames: Buffer[] = [];
  for await (const { frame } of recordingFixtureFrames(indexPath, index)) frames.push(Buffer.from(frame));
  return frames;
}

async function restoredDump(indexPath: string): Promise<Buffer> {
  const destination = join(directory!, `restored-${Math.random().toString(36).slice(2)}.gz`);
  await restoreRawRecordingFixture(indexPath, destination);
  return gunzipSync(await readFile(destination));
}

function record(type: number, payload: Buffer): Buffer {
  const prefix = Buffer.alloc(5);
  prefix.writeUInt8(type, 0);
  prefix.writeUInt32LE(payload.length, 1);
  return Buffer.concat([prefix, payload]);
}

test("publishes the cached recording for concurrent test owners on a cold checkout", async () => {
  directory = await mkdtemp(join(tmpdir(), "raceiq-fixture-"));
  const name = "recording.bin.gz";
  const cached = join(directory, name);
  await writeFile(cached, "cached raw data");
  const sessionDir = join(directory, "artifacts", "sessions");

  await Promise.all(Array.from({ length: 4 }, () => publishSessionTestFixture(cached, sessionDir)));

  expect(await readFile(join(sessionDir, name), "utf8")).toBe("cached raw data");
  expect(await readdir(sessionDir)).toEqual([name]);
});

describe("fixtures:create", () => {
  test("rejects legacy dumps for new fixtures while legacy fixtures still read", async () => {
    directory = await mkdtemp(join(tmpdir(), "raceiq-fixture-"));
    const legacyFrames = await fixtureFrames(LEGACY_INDEX);
    expect(legacyFrames.length).toBeGreaterThan(0);
    const legacyDump = await materializeRawFixture(LEGACY_INDEX);
    expect(await restoredDump(LEGACY_INDEX)).toEqual(gunzipSync(await readFile(legacyDump)));

    // A legacy `.bin` dump, and the same bytes renamed to `.riqdump`: its iRacing v2 header carries no raw records.
    await expect(createRecordingFixture({ dumpPath: legacyDump, outDir: directory, name: "iracing-legacy" }))
      .rejects.toThrow("is not a dump-mode .riqdump recording");
    const renamed = join(directory, "iracing-renamed.riqdump.gz");
    await writeFile(renamed, await readFile(legacyDump));
    await expect(createRecordingFixture({ dumpPath: renamed, outDir: directory }))
      .rejects.toThrow("is not a dump-mode .riqdump recording");
  });

  test("converts a .riqdump with raw records and keeps them byte-for-byte", async () => {
    directory = await mkdtemp(join(tmpdir(), "raceiq-fixture-"));
    const frames = (await fixtureFrames(LEGACY_INDEX)).slice(0, 12);
    const rawBody = Buffer.from("raw irsdk header bytes beyond the known layout", "utf8");
    const rawPayload = Buffer.alloc(16 + rawBody.length);
    rawPayload.writeDoubleLE(1_790_000_000_000, 0);
    rawPayload.writeDoubleLE(1234.5, 8);
    rawBody.copy(rawPayload, 16);
    const header = Buffer.alloc(IRACING_DUMP_HEADER_SIZE);
    IRACING_DUMP_MAGIC.copy(header, 0);
    header.writeUInt32LE(IRACING_DUMP_VERSION, 8);
    header.writeUInt32LE(frames.length, 12);
    const dump = Buffer.concat([
      header,
      record(RAW_HEADER_RECORD_TYPE, rawPayload),
      ...frames.map((frame) => record(0, frame)),
    ]);
    const dumpPath = join(directory, "iracing-2026-12-10T00-00-00-000Z.riqdump");
    await writeFile(dumpPath, dump);

    const indexPath = await createRecordingFixture({ dumpPath, outDir: join(directory, "out") });

    expect((await readRecordingFixtureIndex(indexPath)).gameId).toBe("iracing");
    expect(await fixtureFrames(indexPath)).toEqual(frames);
    const restored = await restoredDump(indexPath);
    expect(restored).toEqual(dump);
    expect([...iterateIRacingRawRecords(restored)].map((raw) => ({ ...raw, body: raw.body.toString("utf8") })))
      .toEqual([{ type: RAW_HEADER_RECORD_TYPE, wallMs: 1_790_000_000_000, monoMs: 1234.5, body: rawBody.toString("utf8") }]);
  });

  test.each([
    ["its own header", KUNOS_DUMP_FORMATS["ac-evo"]],
    ["the ACC header it used before", KUNOS_DUMP_FORMATS.acc],
  ] as const)("creates an AC Evo fixture from a dump with %s", async (_label, { magic, version }) => {
    directory = await mkdtemp(join(tmpdir(), "raceiq-fixture-"));
    const header = Buffer.alloc(16);
    magic.copy(header, 0);
    header.writeUInt32LE(version, 8);
    const dump = Buffer.concat([
      header,
      record(0, Buffer.alloc(800, 1)), record(1, Buffer.alloc(GRAPHICS_EVO.SIZE, 2)), record(2, Buffer.alloc(256, 3)),
    ]);
    const dumpPath = join(directory, "ac-evo-2026-12-10T00-00-00-000Z.riqdump");
    await writeFile(dumpPath, dump);

    const indexPath = await createRecordingFixture({ dumpPath, outDir: join(directory, "out") });

    expect(await fixtureFrames(indexPath)).toHaveLength(1);
    expect(await restoredDump(indexPath)).toEqual(dump);
    await expect(createRecordingFixture({ dumpPath, outDir: join(directory, "acc-out"), gameId: "acc" })).rejects.toThrow();
  });

  test("streams every dump format exactly like the whole-buffer readers, across chunk boundaries", async () => {
    const dumpHeader = (magic: string, version: number, count: number) => {
      const header = Buffer.alloc(16);
      header.write(magic, 0, "ascii");
      header.writeUInt32LE(version, 8);
      header.writeUInt32LE(count, 12);
      return header;
    };
    const bytes = (length: number, seed: number) => Buffer.from(Array.from({ length }, (_, i) => (i * 31 + seed) & 0xff));
    const ams2Frame = (seed: number) => {
      const length = Buffer.alloc(4);
      length.writeUInt32LE(40);
      return Buffer.concat([length, bytes(40, seed)]);
    };
    const evoDump = (magic: string, version: number) => Buffer.concat([
      dumpHeader(magic, version, 0),
      record(0, bytes(20, 1)), record(1, bytes(GRAPHICS_EVO.MAPPED_SIZE, 2)), record(2, bytes(10, 3)),
    ]);
    const dumps = [
      // Kunos: static deduplicated (carried forward), an unknown record type, and a truncated tail.
      ["ac-evo", Buffer.concat([
        dumpHeader("ACCTEST\0", 3, 0),
        record(0, bytes(20, 1)), record(1, bytes(GRAPHICS_EVO.SIZE, 2)), record(2, bytes(10, 3)),
        record(0, bytes(20, 4)), record(1, bytes(GRAPHICS_EVO.SIZE, 5)), record(9, bytes(3, 6)),
        record(0, bytes(20, 7)), record(1, bytes(GRAPHICS_EVO.SIZE, 8)), record(2, bytes(10, 9)),
        record(0, bytes(20, 10)).subarray(0, 12),
      ])],
      ["ac-evo", evoDump("ACEVTST\0", 1)],
      ["acc", Buffer.concat([dumpHeader("ACCTEST\0", 2, 4), record(0, bytes(20, 1)), record(1, bytes(30, 2)), record(2, bytes(10, 3)), record(0, bytes(20, 4)), record(1, bytes(30, 5))])],
      ["lmu", Buffer.concat([dumpHeader("LMUQDMP\0", 2, 0), record(1, bytes(17 + 50, 1)), record(0, bytes(64, 2)), record(1, bytes(17, 3)), record(0, bytes(64, 4))])],
      ["lmu", Buffer.concat([dumpHeader("LMUQDMP\0", 1, 0), record(0, bytes(64, 2)), record(5, bytes(4, 3)), record(0, bytes(64, 4))])],
      ["iracing", Buffer.concat([dumpHeader("IRIQDMP\0", 3, 2), record(1, bytes(30, 1)), record(0, bytes(48, 2)), record(4, bytes(30, 3)), record(0, bytes(48, 4)), record(0, bytes(48, 5))])],
      ["ams2", Buffer.concat([dumpHeader("AMS2DMP1", 1, 2), ams2Frame(1), ams2Frame(2)])],
    ] as const;
    async function* chunks(source: Buffer, size: number) {
      for (let offset = 0; offset < source.length; offset += size) yield source.subarray(offset, offset + size);
    }

    for (const [gameId, dump] of dumps) {
      const expected = [...dumpSourceFrames(gameId, dump)];
      expect(expected.length).toBeGreaterThan(0);
      for (const size of [1, 7, dump.length]) {
        const streamed = [];
        for await (const frame of dumpSourceFramesAsync(gameId, chunks(dump, size))) streamed.push(frame);
        expect(streamed).toEqual(expected);
      }
    }

    for (const dump of [evoDump("ACEVTST\0", 1), evoDump("ACCTEST\0", 3)]) {
      expect([...dumpSourceFrames("acc", dump)]).toEqual([]);
      const streamed = [];
      for await (const frame of dumpSourceFramesAsync("acc", chunks(dump, 7))) streamed.push(frame);
      expect(streamed).toEqual([]);
    }
  });

  test("rejects input that is not a dump of the named game", async () => {
    directory = await mkdtemp(join(tmpdir(), "raceiq-fixture-"));
    const dumpPath = join(directory, "lmu-empty.riqdump");
    await writeFile(dumpPath, Buffer.from("not a dump"));
    await expect(createRecordingFixture({ dumpPath, outDir: directory })).rejects.toThrow();
  });
});
