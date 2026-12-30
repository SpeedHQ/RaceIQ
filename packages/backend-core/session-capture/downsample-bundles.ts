import { rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { eq, inArray } from "drizzle-orm";
import type { DownsampleRecordingRewrite } from "@raceiq/capture-downsampling";
import type { Manifest } from "@raceiq/capture-splitting";
import { prepareCaptureBundle } from "@raceiq/capture-splitting/prepare-bundle";
import { captureSourceFiles } from "@raceiq/capture-splitting/source-files";
import { PARSER_BOOTSTRAP_VERSION } from "@raceiq/capture-formats/session/framing";
import { readDb } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { getSessionCaptureSourceRevision } from "../db/session-queries";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { bundleRewrittenRecording, isCompactRecording, readRecordedSession, type RecordedSession } from "./recording-pass";
import { createSplitCodec } from "./split-windows";
import { iterateSessionCaptureRecordsFromSource, loadCaptureManifest, type SessionCaptureSource } from "./source-loader";
import { zstdCaptureFileInPlace } from "./zstd-swap";

export type DownsampleCaptureBundle = {
  sessionId: number;
  expectedManifestFile: string | null;
  expectedArchiveFile: string | null;
  expectedLayoutVersion: number | null;
  expectedLaps: Array<{ id: number; captureChunkId: string | null; sourceFrameStart: number | null; sourceFrameCount: number | null }>;
  manifestPath: string;
  manifest: Manifest;
};

/** Include all authoritative replay files, not just a manifest's JSON bytes. */
export async function downsampleSourceFiles(rawFile: string, sessionIds: readonly number[]): Promise<Map<string, number>> {
  const rows = await readDb.select({ manifestFile: sessions.captureManifestFile, archiveFile: sessions.captureArchiveFile })
    .from(sessions).where(inArray(sessions.id, [...sessionIds])).all();
  const manifests = new Set(rows.flatMap((row) => row.manifestFile ? [row.manifestFile] : []));
  if (rawFile.endsWith("manifest.json")) manifests.add(rawFile);
  const loaded = [];
  for (const path of manifests) loaded.push({ path, manifest: await loadCaptureManifest(path) });
  return captureSourceFiles({
    rawFile,
    archiveFiles: rows.flatMap((row) => row.archiveFile ? [row.archiveFile] : []),
    manifests: loaded,
  });
}

/** What the sessions of a downsampled recording switch to. */
export interface DownsampleReplacement {
  rawFile: string;
  lapIndexes: DownsampleRecordingRewrite["lapIndexes"];
  bundles: DownsampleCaptureBundle[];
  bytes: number;
}

/** The session when it is stored as compact lap files, which a lower rate must keep. */
export async function compactDownsampleSession(sessionIds: readonly number[]): Promise<RecordedSession | null> {
  if (sessionIds.length !== 1) return null;
  const session = await readRecordedSession(sessionIds[0]!);
  return session && await isCompactRecording(session) ? session : null;
}

async function bundleBytes(bundles: readonly DownsampleCaptureBundle[]): Promise<number> {
  let bytes = 0;
  for (const bundle of bundles) {
    bytes += (await stat(bundle.manifestPath)).size;
    for (const chunk of bundle.manifest.chunks) bytes += (await stat(join(dirname(bundle.manifestPath), chunk.path))).size;
  }
  return bytes;
}

async function prepareCompactReplacement(session: RecordedSession, result: DownsampleRecordingRewrite): Promise<DownsampleReplacement> {
  const lapRows = await readDb.select({
    id: laps.id, captureChunkId: laps.captureChunkId, sourceFrameStart: laps.sourceFrameStart, sourceFrameCount: laps.sourceFrameCount,
  }).from(laps).where(eq(laps.sessionId, session.id)).all();
  const { manifestPath, bundle } = await bundleRewrittenRecording(session, result.outputPath, result.lapIndexes);
  const starts = new Map(bundle.laps.map((lap) => [lap.lapId, lap]));
  const bundles: DownsampleCaptureBundle[] = [{
    sessionId: session.id, expectedManifestFile: session.captureManifestFile, expectedArchiveFile: session.captureArchiveFile,
    expectedLayoutVersion: session.captureLayoutVersion, expectedLaps: lapRows, manifestPath, manifest: bundle.manifest,
  }];
  return {
    rawFile: manifestPath,
    lapIndexes: result.lapIndexes.map((index) => {
      const { startOffset, frameCount } = starts.get(index.lapId)!;
      return { ...index, rawByteOffset: startOffset, rawFrameCount: frameCount };
    }),
    bundles,
    bytes: await bundleBytes(bundles),
  };
}

export async function discardDownsampleBundles(bundles: readonly DownsampleCaptureBundle[]): Promise<void> {
  for (const bundle of bundles) await rm(dirname(bundle.manifestPath), { recursive: true, force: true });
}

/** Null when the new files would take as much space as the old ones. */
export async function prepareDownsampleReplacement(
  source: SessionCaptureSource, sessionIds: readonly number[], compact: RecordedSession | null, result: DownsampleRecordingRewrite, currentBytes: number,
): Promise<DownsampleReplacement | null> {
  let replacement: DownsampleReplacement;
  if (compact) replacement = await prepareCompactReplacement(compact, result);
  else {
    const rawBytes = (await stat(result.outputPath)).size;
    if (rawBytes >= currentBytes) return null;
    const bundles = await prepareDownsampleCaptureBundles({ ...source, rawFile: result.outputPath }, sessionIds, result.lapIndexes);
    replacement = { rawFile: result.outputPath, lapIndexes: result.lapIndexes, bundles, bytes: rawBytes + await bundleBytes(bundles) };
  }
  if (replacement.bytes < currentBytes) return replacement;
  await discardDownsampleBundles(replacement.bundles);
  return null;
}

/** Build immutable replacement artifacts before the transaction switches replay authority. */
async function prepareDownsampleCaptureBundles(
  source: SessionCaptureSource,
  sessionIds: readonly number[],
  indexes: readonly { lapId: number; rawByteOffset: number; rawFrameCount: number }[],
): Promise<DownsampleCaptureBundle[]> {
  const rows = await readDb.select().from(sessions).where(inArray(sessions.id, [...sessionIds])).all();
  const bundles: DownsampleCaptureBundle[] = [];
  const created: string[] = [];
  const rewritten = new Map(indexes.map((index) => [index.lapId, index]));
  try {
    for (const row of rows) {
      const lapRows = await readDb.select().from(laps).where(eq(laps.sessionId, row.id)).all();
      if (row.captureLayoutVersion === null && !row.captureManifestFile && !row.captureArchiveFile && !lapRows.some((lap) => lap.captureChunkId !== null)) continue;
      const metadataWindows = lapRows.map((lap) => {
        const index = rewritten.get(lap.id);
        if (!index) throw new Error(`Cannot publish downsampled bundle without lap ${lap.id} index`);
        return {
          lapId: String(lap.id), lapNumber: lap.lapNumber,
          startByteOffset: index.rawByteOffset, frameCount: index.rawFrameCount,
          ...(lap.lapGuid == null ? {} : { lapGuid: lap.lapGuid }),
          ...(row.originalActivityId == null ? {} : { originalActivityId: row.originalActivityId }),
          ...(row.originalSourceRevision == null ? {} : { originalSourceRevision: row.originalSourceRevision }),
          ...(lap.sourceClockDomain == null ? {} : { sourceClockDomain: lap.sourceClockDomain }),
          ...(lap.sourceLapStartMs == null ? {} : { sourceLapStartMs: lap.sourceLapStartMs }),
          ...(lap.sourceLapEndMs == null ? {} : { sourceLapEndMs: lap.sourceLapEndMs }),
          ...(lap.driverAttribution == null ? {} : { driverAttribution: lap.driverAttribution }),
          ...(lap.driverAttributionStints == null ? {} : { driverAttributionStints: lap.driverAttributionStints }),
          sourceCoverageComplete: false,
        };
      });
      const sourceRevision = getSessionCaptureSourceRevision(await stat(source.rawFile), metadataWindows, source.gameId);
      const windows = metadataWindows.map((window) => ({ ...window, sourceRevision }));
      const game = getServerGame(source.gameId);
      const directory = `${source.rawFile}.session-${row.id}.bundle`;
      const bundle = await prepareCaptureBundle({
        sourcePath: source.rawFile,
        outputDirectory: directory,
        sourceRevision,
        windows,
        source: () => iterateSessionCaptureRecordsFromSource(source, { strict: true }),
        codec: createSplitCodec(game),
        bootstrapVersion: PARSER_BOOTSTRAP_VERSION,
      });
      created.push(directory);
      for (const chunk of bundle.manifest.chunks) {
        await zstdCaptureFileInPlace(join(dirname(bundle.manifestPath), chunk.path), chunk.byteLength, () => false);
      }
      bundles.push({
        sessionId: row.id, expectedManifestFile: row.captureManifestFile,
        expectedArchiveFile: row.captureArchiveFile, expectedLayoutVersion: row.captureLayoutVersion,
        expectedLaps: lapRows.map(({ id, captureChunkId, sourceFrameStart, sourceFrameCount }) => ({ id, captureChunkId, sourceFrameStart, sourceFrameCount })),
        ...bundle,
      });
    }
    return bundles;
  } catch (error) {
    for (const directory of created) await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
