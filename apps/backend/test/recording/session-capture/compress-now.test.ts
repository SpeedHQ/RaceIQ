import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { client } from "@raceiq/db";
import { readZip } from "@raceiq/backend-core/archive/bounded-unzip";
import { deleteSession, enqueueSessionCaptureSplit } from "@raceiq/backend-core/db/session-queries";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { lapSlicingWorkerJob } from "@raceiq/backend-core/session-capture/lap-slice-builder";
import { reprocessSession } from "@raceiq/backend-core/session-capture/reprocess";
import { runSessionCaptureSplitQueueOnce } from "@raceiq/backend-core/session-capture/split-manager";
import { decodeStoredBytes, readStoredEncoding } from "@raceiq/capture-formats/session/stored-file";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { registerRaceStrategyFeature } from "@raceiq/race-strategy-core/server";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { initServerGameAdapters } from "../../../src/games/init";
import { buildLapsZip } from "../../../src/laps/archive";
import { miscRoutes } from "../../../src/routes/system/index";
import { importF1Sessions, readableContent, runPass, storedSession } from "../../support/session-capture/f1-recording";

initGameAdapters();
initServerGameAdapters();
registerRaceStrategyFeature();
registerDriverProfileLapNotifier(() => {});

const originalDirectory = loadSettings().recordingDirectory;
let directory: string;
const created: number[] = [];

beforeAll(async () => {
  runWorkerJobsInline([lapSlicingWorkerJob]);
  directory = await mkdtemp(join(tmpdir(), "raceiq-compress-now-"));
  saveSettings({ ...loadSettings(), recordingDirectory: directory });
});
afterEach(async () => {
  for (const id of created.splice(0)) await deleteSession(id);
});
afterAll(async () => {
  runWorkerJobsInline(null);
  saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
  await rm(directory, { recursive: true, force: true });
});

async function splitIntoLaps(id: number): Promise<void> {
  await enqueueSessionCaptureSplit(id);
  while (await runSessionCaptureSplitQueueOnce(new Set([id])));
  expect((await storedSession(id)).captureLayoutVersion).toBe(1);
}

async function gzipRecording(id: number): Promise<string> {
  const rawFile = (await storedSession(id)).rawFile!;
  await writeFile(rawFile, gzipSync(await readFile(rawFile)));
  return rawFile;
}

/** `plainFiles`: whether the page counts uncompressed files before the compression. */
const STORED_AS: Record<string, { store: (id: number) => Promise<unknown>; plainFiles: boolean }> = {
  "one plain file": { store: async () => {}, plainFiles: true },
  "one file split into laps": { store: splitIntoLaps, plainFiles: true },
  "a compact session": { store: () => runPass(), plainFiles: false },
  "gzip under a .bin name": { store: gzipRecording, plainFiles: false },
  "one .bin.gz file": {
    store: async (id) => {
      const rawFile = await gzipRecording(id);
      await rename(rawFile, `${rawFile}.gz`);
      await client.execute({ sql: "UPDATE sessions SET raw_file=? WHERE id=?", args: [`${rawFile}.gz`, id] });
    },
    plainFiles: false,
  },
};

async function captureFiles(): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile() && /\.bin(?:\.gz)?$/.test(entry.name)).map((entry) => join(entry.parentPath, entry.name)).sort();
}

async function decodedHashes(paths: readonly string[]): Promise<string[]> {
  const hashes: string[] = [];
  for (const path of paths) hashes.push(Bun.SHA256.hash(decodeStoredBytes(await readFile(path)), "hex"));
  return hashes;
}

async function uncompressedCount(): Promise<number> {
  const response = await miscRoutes.request("/api/storage/sessions");
  return (await response.json() as { binCount: number }).binCount;
}

async function exportedRecordings(lapId: number): Promise<Record<string, string>> {
  const files = await readZip((await buildLapsZip([lapId])).bytes);
  const recordings = Object.entries(files).filter(([name]) => name.endsWith(".gz"));
  expect(recordings.length).toBeGreaterThan(0);
  return Object.fromEntries(recordings.map(([name, bytes]) => [name, Bun.SHA256.hash(decodeStoredBytes(Buffer.from(bytes)), "hex")]));
}

test.each(Object.keys(STORED_AS))("Compress now leaves nothing uncompressed and every lap opens the same: %s", async (storedAs) => {
  const [id] = await importF1Sessions(1);
  created.push(id!);
  await client.execute({ sql: "UPDATE sessions SET created_at='2020-01-01 00:00:00' WHERE id=?", args: [id!] });
  // The import queues a split, and compression leaves the source of a queued split alone.
  await client.execute({ sql: "DELETE FROM session_capture_split_jobs WHERE session_id=?", args: [id!] });
  await STORED_AS[storedAs]!.store(id!);
  const session = await storedSession(id!);
  const content = await readableContent(id!);
  expect(content.laps[0]!.telemetry!.length).toBeGreaterThan(1_000);
  const exported = await exportedRecordings(content.laps[0]!.id);
  const files = await captureFiles();
  const hashes = await decodedHashes(files);
  expect(await uncompressedCount() > 0).toBe(STORED_AS[storedAs]!.plainFiles);

  const response = await miscRoutes.request("/api/storage/compress", { method: "POST" });

  expect(response.status).toBe(200);
  expect(await uncompressedCount()).toBe(0);
  expect(await captureFiles()).toEqual(files);
  expect(await decodedHashes(files)).toEqual(hashes);
  for (const path of files) expect(await readStoredEncoding(path)).not.toBe("gzip");
  expect(await storedSession(id!)).toEqual(session);
  expect(Bun.deepEquals(await readableContent(id!), content)).toBeTrue();
  expect(await exportedRecordings(content.laps[0]!.id)).toEqual(exported);

  await reprocessSession(id!);
  const reprocessed = await readableContent(id!);
  expect(reprocessed.sha256).toBe(content.sha256);
  expect(reprocessed.laps.map(({ parseError, telemetry }) => [parseError, telemetry?.length])).toEqual(content.laps.map(({ parseError, telemetry }) => [parseError, telemetry?.length]));
}, 120_000);
