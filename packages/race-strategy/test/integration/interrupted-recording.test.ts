import { execFile } from "node:child_process";
import { expect, test } from "bun:test";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { StintsResponseSchema } from "@raceiq/shared/racing/strategy/strategy-schemas";
import { ingestNativeRun, type NativeLap } from "../e2e/native-source";
import { apiRequest, eventually, waitForPublishedLaps, withStrategyServer } from "../support/server";

const headers = { "X-Game-Id": "fm-2023" };
const lap: NativeLap = { fuelUsed: 0.02, wear: [0.008, 0.01, 0.006, 0.004] };

interface StoredManifest {
  sourceRecordCount: number;
  sourceByteLength: number;
  chunks: { id: string; path: string; lapNumber?: number; sourceStart: number; sourceByteStart: number }[];
}

async function stints(apiURL: string) {
  const response = await apiRequest(apiURL, "/api/sessions/1/stints", { headers });
  expect(response.ok, response.text).toBe(true);
  return StintsResponseSchema.parse(JSON.parse(response.text)).stints
    .map(({ id, completedLaps, fuel, tires }) => ({ id, completedLaps, fuel, tires }));
}

const runQuery = `
import { createClient } from "@libsql/client";
const db = createClient({ url: process.argv[1] });
const { rows } = await db.execute(process.argv[2]);
console.log(JSON.stringify(rows));
db.close();
`;

// libsql keeps the file open on Windows until its handle is collected, which blocks removing the data directory.
async function query(dataDir: string, sql: string) {
  const { stdout } = await promisify(execFile)(
    process.execPath, ["-e", runQuery, pathToFileURL(join(dataDir, "app.db")).href, sql], { cwd: import.meta.dir },
  );
  return JSON.parse(stdout) as Record<string, string | number | null>[];
}

function storedLaps(dataDir: string) {
  return query(dataDir, "SELECT id, lap_number AS lap, raw_byte_offset AS offset, raw_frame_count AS frames FROM laps ORDER BY id");
}

async function dropPublishedLapsFrom(dataDir: string, lapNumber: number): Promise<{ path: string; removed: string[] }> {
  const path = String((await query(dataDir, "SELECT raw_file AS file FROM sessions WHERE id = 1"))[0]!.file);
  const manifest = JSON.parse(await readFile(path, "utf8")) as StoredManifest;
  const cut = manifest.chunks.findIndex((chunk) => chunk.lapNumber !== undefined && chunk.lapNumber >= lapNumber);
  expect(cut).toBeGreaterThan(0);
  const removed = manifest.chunks.slice(cut);
  const interrupted = JSON.stringify({
    ...manifest, chunks: manifest.chunks.slice(0, cut),
    sourceRecordCount: removed[0]!.sourceStart, sourceByteLength: removed[0]!.sourceByteStart,
  });
  await writeFile(`${path}.recovery`, interrupted);
  await writeFile(path, interrupted);
  await query(dataDir, `UPDATE laps SET capture_chunk_id = NULL, source_frame_start = NULL, source_frame_count = NULL WHERE lap_number >= ${lapNumber}`);
  const files = await readdir(dirname(path));
  for (const chunk of removed) expect(files).toContain(chunk.path);
  return { path, removed: removed.map((chunk) => chunk.path) };
}

async function recordElevenLaps(apiURL: string, udpPort: number): Promise<void> {
  await ingestNativeRun({ carId: 642, laps: Array.from({ length: 11 }, () => lap) }, udpPort);
  await eventually(() => stints(apiURL), (rows) => {
    expect(rows.reduce((total, row) => total + row.completedLaps, 0)).toBe(11);
  }, 30_000);
}

test("a crash before the last laps are published keeps every saved lap and stint", () => withStrategyServer(async (runtime) => {
  const { apiURL, dataDir, udpPort } = runtime;
  await recordElevenLaps(apiURL, udpPort);
  await waitForPublishedLaps(runtime, 1, 11);
  const lapsBefore = await storedLaps(dataDir);
  const stintsBefore = await stints(apiURL);
  await runtime.crash();
  const { path } = await dropPublishedLapsFrom(dataDir, 10);
  await runtime.restart();
  await runtime.waitForStrategyBackfill();
  expect(await storedLaps(dataDir)).toEqual(lapsBefore);
  expect(await stints(apiURL)).toEqual(stintsBefore);
  const manifest = JSON.parse(await readFile(path, "utf8")) as StoredManifest;
  expect(manifest.chunks.map((chunk) => chunk.lapNumber).filter((number) => number !== undefined)).toEqual(lapsBefore.map((row) => row.lap));
  for (const id of [10, 11]) {
    const telemetry = await apiRequest(apiURL, `/api/laps/${id}`, { headers });
    expect(telemetry.ok, telemetry.text.slice(0, 200)).toBe(true);
    expect((JSON.parse(telemetry.text) as { telemetry: unknown[] }).telemetry.length).toBeGreaterThanOrEqual(240);
  }
  const reprocessed = await apiRequest(apiURL, "/api/sessions/1/reprocess", { method: "POST", timeoutMs: 60_000 });
  expect(reprocessed.ok, reprocessed.text).toBe(true);
  expect(await storedLaps(dataDir)).toEqual(lapsBefore);
}), 240_000);

test("a crash that loses the last lap files keeps saved laps and stints, and reprocessing explains why it refuses", () => withStrategyServer(async (runtime) => {
  const { apiURL, dataDir, udpPort } = runtime;
  await recordElevenLaps(apiURL, udpPort);
  await waitForPublishedLaps(runtime, 1, 11);
  const lapsBefore = await storedLaps(dataDir);
  const stintsBefore = await stints(apiURL);
  await runtime.crash();
  const { path, removed } = await dropPublishedLapsFrom(dataDir, 11);
  for (const file of removed) await rm(join(dirname(path), file));
  await runtime.restart();
  await runtime.waitForStrategyBackfill();
  expect(await storedLaps(dataDir)).toEqual(lapsBefore);
  expect(await stints(apiURL)).toEqual(stintsBefore);
  const manual = await apiRequest(apiURL, "/api/sessions/1/reprocess", { method: "POST", timeoutMs: 60_000 });
  expect(manual.status).toBe(409);
  expect(JSON.parse(manual.text)).toEqual({ error: "Session 1 recording ends before lap 11; preserving 11 saved lap(s)" });
  expect(await storedLaps(dataDir)).toEqual(lapsBefore);
  expect(await stints(apiURL)).toEqual(stintsBefore);
}), 240_000);
