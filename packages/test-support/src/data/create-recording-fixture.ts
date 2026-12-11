/**
 * Convert a dump-mode recording into a committed recording fixture:
 *   bun run fixtures:create <dump> [--name <fixture-name>] [--game <gameId>] [--out <dir>]
 *
 * Accepts `.riqdump` raw dumps (raw records are kept byte-for-byte) and legacy
 * `.bin` dumps, gzipped or not. Writes `<out>/<name>/fixture.json` plus the
 * gzipped dump split into parts, then restores it to prove it round-trips.
 */
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { type FileHandle, mkdir, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createGunzip, createGzip } from "node:zlib";
import { parseArgs } from "node:util";
import { RAW_DUMP_EXTENSION } from "@raceiq/capture-formats/raw-dump";
import { type GameId, KNOWN_GAME_IDS } from "@raceiq/shared/games/ids";
import { dumpSourceFramesAsync } from "./dump-source-frames";
import {
  RECORDING_FIXTURE_PART_BYTES,
  type RecordingFixtureIndexV3,
  restoreRawRecordingFixture,
} from "./recording-fixture";

const root = resolve(import.meta.dir, "../../../..");

export interface CreateRecordingFixtureOptions {
  dumpPath: string;
  /** Directory that receives `<name>/fixture.json`. */
  outDir: string;
  name?: string;
  gameId?: GameId;
}

function fixtureNameFromPath(path: string): string {
  return basename(path).replace(/\.(?:riqdump|bin)(?:\.gz)?$/i, "");
}

function gameIdFromName(name: string): GameId {
  const stripped = name.startsWith("session-") ? name.slice("session-".length) : name;
  const gameId = [...KNOWN_GAME_IDS].sort((a, b) => b.length - a.length)
    .find((id) => stripped === id || stripped.startsWith(`${id}-`));
  if (!gameId) throw new Error(`Cannot detect game from "${name}"; pass --game (${KNOWN_GAME_IDS.join(", ")})`);
  return gameId;
}

async function isGzip(path: string): Promise<boolean> {
  const file = await open(path, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(2), 0, 2, 0);
    return bytesRead === 2 && buffer[0] === 0x1f && buffer[1] === 0x8b;
  } finally {
    await file.close();
  }
}

/** Uncompressed dump bytes, streamed: dumps can exceed what a Buffer may hold. */
function dumpBytes(path: string, gzipped: boolean): AsyncIterable<Uint8Array> {
  const input = createReadStream(path);
  if (!gzipped) return input;
  const decoded = createGunzip();
  input.on("error", (error) => decoded.destroy(error));
  return input.pipe(decoded);
}

export async function createRecordingFixture(options: CreateRecordingFixtureOptions): Promise<string> {
  const name = options.name ?? fixtureNameFromPath(options.dumpPath);
  const gameId = options.gameId ?? gameIdFromName(name);
  const gzipped = await isGzip(options.dumpPath);
  let frameCount = 0;
  for await (const _ of dumpSourceFramesAsync(gameId, dumpBytes(options.dumpPath, gzipped))) frameCount++;
  if (frameCount === 0) throw new Error(`No ${gameId} frames in ${options.dumpPath}`);

  const directory = join(options.outDir, name);
  const file = `${name}${RAW_DUMP_EXTENSION}.gz`;
  await mkdir(directory, { recursive: true });
  // Parts of an earlier, longer run (and its index) must not survive next to this run's output.
  const removeOutputs = async () => {
    for (const entry of await readdir(directory)) {
      if (entry.startsWith(file) || entry === "fixture.json") await rm(join(directory, entry), { force: true });
    }
  };
  await removeOutputs();
  const hash = createHash("sha256");
  const compressor = createGzip({ level: 9 });
  const feed = (async () => {
    for await (const chunk of dumpBytes(options.dumpPath, gzipped)) {
      hash.update(chunk);
      if (!compressor.write(chunk)) {
        const { promise, resolve } = Promise.withResolvers<void>();
        compressor.once("drain", resolve);
        await promise;
      }
    }
    compressor.end();
  })();
  feed.catch((error) => compressor.destroy(error));
  // Parts are cut at fixed byte offsets of the gzip stream and concatenated back on read.
  let parts = 0;
  let written = RECORDING_FIXTURE_PART_BYTES;
  let output: FileHandle | null = null;
  try {
    for await (const chunk of compressor as AsyncIterable<Buffer>) {
      for (let offset = 0; offset < chunk.length;) {
        if (written === RECORDING_FIXTURE_PART_BYTES) {
          await output?.close();
          parts++;
          output = await open(join(directory, `${file}.part${parts}`), "w");
          written = 0;
        }
        const take = Math.min(chunk.length - offset, RECORDING_FIXTURE_PART_BYTES - written);
        await output!.write(chunk.subarray(offset, offset + take));
        offset += take;
        written += take;
      }
    }
    await feed;
  } catch (error) {
    await output?.close();
    output = null;
    await removeOutputs();
    throw error;
  } finally {
    await output?.close();
  }
  if (parts === 1) await rename(join(directory, `${file}.part1`), join(directory, file));
  const index: RecordingFixtureIndexV3 = {
    version: 3,
    gameId,
    rawSha256: hash.digest("hex"),
    file,
    parts,
    frameCount,
  };
  const indexPath = join(directory, "fixture.json");
  await writeFile(indexPath, `${JSON.stringify(index, null, 2)}\n`);

  const check = join(tmpdir(), `raceiq-fixture-check-${randomUUID()}.gz`);
  try {
    await restoreRawRecordingFixture(indexPath, check);
  } finally {
    await rm(check, { force: true });
  }
  return indexPath;
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { name: { type: "string" }, game: { type: "string" }, out: { type: "string" } },
  });
  const dumpPath = positionals[0];
  if (!dumpPath) {
    console.error("Usage: bun run fixtures:create <dump> [--name <fixture-name>] [--game <gameId>] [--out <dir>]");
    process.exit(1);
  }
  if (values.game && !KNOWN_GAME_IDS.includes(values.game as GameId)) {
    console.error(`Unknown game "${values.game}"; expected one of ${KNOWN_GAME_IDS.join(", ")}`);
    process.exit(1);
  }
  const indexPath = await createRecordingFixture({
    dumpPath: resolve(dumpPath),
    outDir: resolve(values.out ?? join(root, "packages/test-fixtures/artifacts/sessions")),
    name: values.name,
    gameId: values.game as GameId | undefined,
  });
  console.log(`[ok]   ${indexPath}`);
}
