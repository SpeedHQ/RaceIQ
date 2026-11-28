import Database from "libsql";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { Effect } from "effect";
import { splitCapture } from "@raceiq/capture-splitting";
import { iterateSessionCaptureRecordsAsync } from "@raceiq/capture-formats/session/framing";
import { iterateSessionCaptureRecordsFromSource } from "@raceiq/backend-core/session-capture/source-loader";
import { getServerGame } from "@raceiq/backend-core/games/registry";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { developmentReleaseFeatures } from "@raceiq/tooling-release/release/development-release-features";
import type { GameId } from "@raceiq/shared/games/ids";
import { initServerGameAdapters } from "../../src/games/init";
import { prepareLapWindowsForSplit } from "../../src/session-capture/split-windows";

const [dbFile, input, game, output] = process.argv.slice(2);
if (!dbFile || !input || !game || !output) throw new Error("Expected prepared database, normalized source directory, game ID and output directory");
const gameId = game as GameId;
initGameAdapters(developmentReleaseFeatures);
initServerGameAdapters(developmentReleaseFeatures);
const db = new Database(dbFile, { readonly: true });
const metadata = JSON.parse(await readFile(join(input, "source.json"), "utf8"));
const sourcePath = resolve(input, "source.bin");
const sessions = db.prepare("SELECT id, raw_file AS rawFile, car_id AS carId, track_id AS trackId FROM sessions WHERE game_id = ? ORDER BY id").all(gameId) as {id: number; rawFile: string; carId: string; trackId: string}[];
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const ranges: {lapId: string; lapNumber: number; first: string; last: string}[] = [];
for (const session of sessions) {
  const laps = db.prepare("SELECT id, lap_number AS lapNumber, raw_byte_offset AS start, coalesce(source_frame_count,raw_frame_count) AS count FROM laps WHERE session_id = ? ORDER BY raw_byte_offset").all(session.id) as {id: number; lapNumber: number; start: number; count: number}[];
  const starts = new Map(laps.map(lap => [lap.start, lap]));
  const ends = new Map<number, {lapId: string; lapNumber: number; first: string}>();
  let ordinal = 0;
  for await (const record of iterateSessionCaptureRecordsFromSource({ ...session, source: null, gameId, captureFormatVersion: 1 }, {strict: true})) {
    if (record.kind !== "frame") continue;
    const lap = starts.get(record.offset);
    if (lap) ends.set(ordinal + lap.count - 1, {lapId: String(lap.id), lapNumber: lap.lapNumber, first: hash(record.frame)});
    const ending = ends.get(ordinal++);
    if (ending) ranges.push({...ending, last: hash(record.frame)});
  }
}
db.close();
const wanted = new Set(ranges.flatMap(range => [range.first, range.last]));
const positions = new Map<string, {offset: number; ordinal: number}[]>();
let ordinal = 0;
for await (const record of iterateSessionCaptureRecordsAsync(createReadStream(sourcePath, {highWaterMark: 1024 * 1024}), {strict: true})) {
  if (record.kind !== "frame") throw new Error(`Unexpected ${record.kind} in raw fixture`);
  const digest = hash(record.frame);
  if (wanted.has(digest)) {
    const found = positions.get(digest) ?? [];
    found.push({offset: record.offset, ordinal});
    positions.set(digest, found);
  }
  ordinal++;
}
const windows = ranges.flatMap(range => {
  const first = positions.get(range.first)?.[0];
  const last = positions.get(range.last)?.find(pos => first && pos.ordinal >= first.ordinal);
  if (!first && !last) return [];
  if (!first || !last) throw new Error(`Incomplete source window for ${JSON.stringify(range)}`);
  return [{lapId: range.lapId, lapNumber: range.lapNumber, startByteOffset: first.offset, frameCount: last.ordinal - first.ordinal + 1}];
}).sort((a,b) => a.startByteOffset-b.startByteOffset);
if (!windows.length) throw new Error(`No lap windows matched ${input}`);
const prepared = await prepareLapWindowsForSplit({rawFile: sourcePath, gameId, source: null, carId: "", trackId: "", captureFormatVersion: 1}, windows, getServerGame(gameId));
await mkdir(output, {recursive: true});
const manifest = await Effect.runPromise(splitCapture({sourcePath, outputDirectory: output, gameId, sourceRevision: metadata.rawSha256, lapWindows: prepared}));
if (manifest.version !== 3) throw new Error("Expected physical split manifest");
const chunks = [];
for (const chunk of manifest.chunks) {
  const path = join(output, chunk.path);
  await pipeline(createReadStream(path), createGzip(), createWriteStream(`${path}.gz`, {flags: "wx"}));
  const compressedSize = (await stat(`${path}.gz`)).size;
  const partSize = 95_000_000;
  const parts = Math.ceil(compressedSize / partSize);
  if (parts > 1) {
    for (let part = 0; part < parts; part++) {
      const start = part * partSize;
      await pipeline(
        createReadStream(`${path}.gz`, { start, end: Math.min(start + partSize, compressedSize) - 1 }),
        createWriteStream(`${path}.gz.part${part + 1}`, { flags: "wx" }),
      );
    }
    await rm(`${path}.gz`);
  }
  chunks.push({file: `${basename(path)}.gz`, ...(parts > 1 ? { parts } : {}), firstFrame: 0, frameCount: chunk.recordCount});
  await rm(path);
}
await writeFile(join(output, "fixture.json"), JSON.stringify({version: 1, gameId, rawHeader: metadata.rawHeader, rawFraming: metadata.rawFraming, rawSha256: metadata.rawSha256, chunks}, null, 2) + "\n", {flag: "wx"});
console.log(`${gameId}: ${ordinal} source frames, ${windows.length} laps, ${chunks.length} chunks`);
