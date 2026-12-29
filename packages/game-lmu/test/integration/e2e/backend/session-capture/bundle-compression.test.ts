import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { readZip } from "@raceiq/backend-core/archive/bounded-unzip";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheDelete } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { lapSlicingWorkerJob } from "@raceiq/backend-core/session-capture/lap-slice-builder";
import { buildLapsZip } from "@raceiq/backend/test-support/lap-archive";
import { initServerGameAdapters } from "@raceiq/backend/test-support/games";
import { db } from "@raceiq/db";
import { sessions } from "@raceiq/db/schema";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { runUserCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
import { importSessionBin } from "@raceiq/backend-core/session-capture/import-capture";
import { readLmuOpponentRetention } from "@raceiq/backend-core/session-capture/lmu-companion";
import { loadLmuOpponentInterval, readLmuOpponentIndex } from "@raceiq/backend-core/lap-analysis/lmu-opponent-index";
import {
  getLmuOpponentIndexStatus,
  preserveLmuOpponentIndex,
  reconcileLmuOpponentIndexes,
  startLmuOpponentIndexRuntime,
  stopLmuOpponentIndexRuntime,
} from "@raceiq/backend-core/session-capture/lmu-opponent-index-runtime";
import { iterateSessionCaptureRecordsFromSource, loadCaptureManifest, type SessionCaptureSource } from "@raceiq/backend-core/session-capture/source-loader";
import { decodeStoredBytes, readStoredEncoding } from "@raceiq/capture-formats/session/stored-file";
import { encodeSlicedGzip } from "@raceiq/capture-formats/test-support/sliced-gzip";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { makeLmuOpponentCapture } from "@raceiq/game-lmu/test-support/opponents";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";

beforeAll(() => {
  initGameAdapters();
  initServerGameAdapters();
  runWorkerJobsInline([lapSlicingWorkerJob]);
});
afterAll(() => runWorkerJobsInline(null));

async function replayDigest(source: SessionCaptureSource): Promise<string> {
  const digest = new Bun.CryptoHasher("sha256");
  for await (const record of iterateSessionCaptureRecordsFromSource(source, { strict: true })) {
    digest.update(`${record.kind}:${record.offset}:${record.endOffset};`);
    if (record.kind === "frame") digest.update(record.frame);
  }
  return digest.digest("hex");
}

function rewriteFile(path: string): void {
  writeFileSync(`${path}.copy`, readFileSync(path));
  renameSync(`${path}.copy`, path);
}

async function lapTelemetry(lapId: number) {
  cacheDelete(lapId);
  const lap = await getLapById(lapId);
  expect(lap?.parseError).toBeUndefined();
  return lap!.telemetry;
}

/** Decoded recordings of an exported lap. The archive manifest holds the time of the export. */
async function exportedRecordings(lapId: number): Promise<Record<string, string>> {
  const files = await readZip((await buildLapsZip([lapId])).bytes);
  const recordings = Object.entries(files).filter(([name]) => name.endsWith(".gz"));
  expect(recordings.length).toBeGreaterThan(0);
  return Object.fromEntries(recordings.map(([name, bytes]) => [name, Bun.SHA256.hash(decodeStoredBytes(Buffer.from(bytes)), "hex")]));
}

test.each(["plain", "gzip"] as const)("compressing a %s LMU bundle keeps its opponents complete and its index ready without a rebuild", async (storedAs) => {
  // The recording gets its starting encoding before anything reads it.
  await stopLmuOpponentIndexRuntime();
  const sessionIds: number[] = [];
  try {
    const imported = await importSessionBin(makeLmuOpponentCapture({ identity: `compression-${crypto.randomUUID()}` }), "lmu", { notifyDriverProfile: false });
    sessionIds.push(...new Set(imported.laps.map(({ sessionId }) => sessionId)));
    const session = await db.select().from(sessions).where(eq(sessions.id, sessionIds[0]!)).get();
    const manifestPath = realpathSync(session!.captureManifestFile!);
    const manifest = await loadCaptureManifest(manifestPath);
    if (manifest.version !== 3) throw new Error("expected a version 3 manifest");
    const companionPath = join(dirname(manifestPath), manifest.opponentCompanion!.file);
    const chunkPaths = manifest.chunks.map((chunk) => join(dirname(manifestPath), chunk.path));
    const bundlePaths = [companionPath, ...chunkPaths];
    const originals = bundlePaths.map((path) => readFileSync(path));
    if (storedAs === "gzip") {
      writeFileSync(companionPath, gzipSync(originals[0]!));
      for (const [index, path] of chunkPaths.entries()) {
        const original = originals[index + 1]!;
        writeFileSync(path, encodeSlicedGzip(original, [original.length >> 1]));
      }
    }
    const lapId = imported.laps[0]!.lapId;
    const telemetryBefore = await lapTelemetry(lapId);
    const exportBefore = await exportedRecordings(lapId);
    startLmuOpponentIndexRuntime();
    const source: SessionCaptureSource = {
      rawFile: manifestPath, source: session!.source, gameId: "lmu", carId: session!.carId, trackId: session!.trackId,
      captureFormatVersion: session!.captureFormatVersion,
    };
    expect(await reconcileLmuOpponentIndexes({ awaitPreparation: true })).toBe("ready");
    const before = await getLmuOpponentIndexStatus(source);
    expect(before.indexState).toBe("ready");
    const digestBefore = await replayDigest(source);
    const readOpponentLap = async () => {
      const { publicationPath, retention, sourceDependencies } = await getLmuOpponentIndexStatus(source);
      const index = await readLmuOpponentIndex(publicationPath!, { sourceRevision: retention.sourceRevision, sourceDependencies });
      const { stats: _stats, ...lap } = await loadLmuOpponentInterval(index, index.manifest.intervals[0]!.opponentLapId);
      return lap;
    };
    const lapBefore = await readOpponentLap();
    // Without the scheduler, any lost index stays visible as "queued" instead of being rebuilt.
    await stopLmuOpponentIndexRuntime();

    await runUserCompressionNow();

    expect(await Promise.all(bundlePaths.map(readStoredEncoding))).toEqual(bundlePaths.map(() => "zstd"));
    for (const [index, path] of bundlePaths.entries()) expect(decodeStoredBytes(readFileSync(path)).equals(originals[index]!)).toBe(true);
    expect(await lapTelemetry(lapId)).toEqual(telemetryBefore);
    expect(await exportedRecordings(lapId)).toEqual(exportBefore);
    expect(await readLmuOpponentRetention(manifestPath)).toMatchObject({ opponentRetention: "retained", opponentAvailability: "complete" });
    expect(await replayDigest(source)).toBe(digestBefore);
    const after = await getLmuOpponentIndexStatus(source);
    expect(after).toMatchObject({ indexState: "ready", publicationPath: before.publicationPath });
    expect(after.sourceDependencies).not.toEqual(before.sourceDependencies);
    expect(await readOpponentLap()).toEqual(lapBefore);

    expect(await preserveLmuOpponentIndex(manifestPath, async () => {
      rewriteFile(companionPath);
      rewriteFile(chunkPaths[0]!);
      return [companionPath];
    })).toBe(true);
    const changed = await getLmuOpponentIndexStatus(source);
    expect(changed.indexState).toBe("queued");

    const statePath = join(`${manifestPath}.opponent-index`, "state.json");
    writeFileSync(statePath, JSON.stringify({
      ...JSON.parse(readFileSync(statePath, "utf8")),
      indexState: "failed", sourceDependencies: changed.sourceDependencies, publicationPath: null, error: "failed",
    }));
    expect(await preserveLmuOpponentIndex(manifestPath, async () => {
      rewriteFile(companionPath);
      return [companionPath];
    })).toBe(true);
    expect((await getLmuOpponentIndexStatus(source)).indexState).toBe("failed");
  } finally {
    await stopLmuOpponentIndexRuntime();
    for (const sessionId of sessionIds) await deleteSession(sessionId).catch(() => {});
    // A stopped runtime ignores every later index request in this process.
    startLmuOpponentIndexRuntime();
  }
}, 600_000);
