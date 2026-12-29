import { lstat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Manifest } from "@raceiq/capture-splitting";
import { replaceFile, syncDirectory } from "@raceiq/capture-formats/session/durable-directory";
import { readStoredEncoding, type StoredEncoding } from "@raceiq/capture-formats/session/stored-file";
import type { GameId } from "@raceiq/shared/games/ids";
import { runWorkerJob } from "@raceiq/worker-pool/client";
import { WorkerJobError } from "@raceiq/worker-pool/job";
import { getLapSliceIndexKeys, saveLapSliceIndex } from "../db/lap-slice-index-queries";
import { isSessionActive } from "../telemetry/live-pipeline";
import { fileIdentity, removeTemporaryFile } from "./gzip-swap";
import { lapSliceIndexKey, sameLapSliceIndexKey, type LapSliceIndexKey } from "./lap-slice-index";
import { lapSlicingJob, type LapSlicingResult } from "./lap-slice-job";
import { bundleTempPath, isKeptAsIs, keepFileAsIs } from "./zstd-swap";

export interface LapToSlice {
  readonly lapId: number;
  readonly gameId: GameId;
  readonly path: string;
  readonly byteLength: number;
  readonly frameByteOffset: number;
  readonly frameCount: number;
}

/**
 * `done`: the lap has an index, or a record that it cannot have one. `failed`: the job itself broke, and the file is
 * left alone until the app restarts. `recording` and `unavailable`: nothing was changed; try again later.
 */
export type LapSlicingOutcome = "done" | "failed" | "recording" | "unavailable";

/** No real recording has proven that these games decode the same from a slice. */
const WHOLE_LAP_GAMES: ReadonlySet<GameId> = new Set<GameId>(["gt7"]);
const failedPaths = new Set<string>();

/** Test seam: forgets failed jobs, as a restart of the app does. */
export function clearFailedSlicingForTest(): void { failedPaths.clear(); }

async function sliceableEncoding(path: string, byteLength: number): Promise<StoredEncoding | null> {
  const info = await lstat(path).catch(() => null);
  if (!info?.isFile()) return null;
  const encoding = await readStoredEncoding(path);
  return encoding === "compact" || (encoding === "identity" && info.size !== byteLength) ? null : encoding;
}

function describeLapFile(directory: string, gameId: GameId, chunk: Manifest["chunks"][number]): LapToSlice | null {
  const { kind, lapId, path, byteLength, ownedFrameByteOffset, ownedFrameCount } = chunk;
  if (kind !== "lap" || !lapId || ownedFrameByteOffset === undefined || ownedFrameCount === undefined) return null;
  if (basename(path) !== path || !path.endsWith(".bin")) return null;
  return { lapId: Number(lapId), gameId, path: join(directory, path), byteLength, frameByteOffset: ownedFrameByteOffset, frameCount: ownedFrameCount };
}

async function needsSlicing(lap: LapToSlice, stored: LapSliceIndexKey | null): Promise<boolean> {
  const encoding = await sliceableEncoding(lap.path, lap.byteLength);
  if (!encoding) return false;
  const current = lapSliceIndexKey(lap.gameId, await fileIdentity(lap.path), lap.frameByteOffset, lap.frameCount);
  if (!stored || !sameLapSliceIndexKey(stored, current)) return true;
  return encoding === "gzip" && !await isKeptAsIs(lap.path);
}

/** Lap files of a bundle that have no current index, and those that older versions stored as gzip. */
export async function findLapsToSlice(directory: string, manifest: Manifest): Promise<LapToSlice[]> {
  const { gameId } = manifest;
  if (WHOLE_LAP_GAMES.has(gameId)) return [];
  const candidates = manifest.chunks
    .flatMap((chunk) => describeLapFile(directory, gameId, chunk) ?? [])
    .filter(({ path }) => !failedPaths.has(path));
  const keys = await getLapSliceIndexKeys(candidates.map(({ lapId }) => lapId));
  const pending: LapToSlice[] = [];
  for (const lap of candidates) {
    const stored = keys.get(lap.lapId);
    if (stored !== undefined && await needsSlicing(lap, stored)) pending.push(lap);
  }
  return pending;
}

async function runSlicingJob(lap: LapToSlice, tempPath: string): Promise<LapSlicingResult | Exclude<LapSlicingOutcome, "done">> {
  const { path, byteLength, gameId, frameByteOffset, frameCount } = lap;
  try {
    return await runWorkerJob(lapSlicingJob, { path, tempPath, byteLength, gameId, frameByteOffset, frameCount });
  } catch (error) {
    if (!(error instanceof WorkerJobError)) throw error;
    if (error.reason === "recording") return "recording";
    if (error.reason !== "worker-failed") return "unavailable";
    console.error(`[Compressor] Failed to slice capture file ${path}:`, error);
    failedPaths.add(path);
    return "failed";
  }
}

/**
 * Slices one lap file on the worker pool, swaps it in and stores its index. The original stays in place until the
 * sliced file is verified, and a file whose index was not stored is indexed by a later pass.
 */
export async function sliceLapFile(lap: LapToSlice, onReplaced: () => void): Promise<LapSlicingOutcome> {
  const { path } = lap;
  const tempPath = bundleTempPath(path);
  const sourceIdentity = await fileIdentity(path);
  try {
    const result = await runSlicingJob(lap, tempPath);
    if (typeof result === "string") return result;
    if (isSessionActive()) return "recording";
    if (await fileIdentity(path) !== sourceIdentity) throw new Error("Capture file changed while it was sliced");
    if (result.replacesFile) {
      await replaceFile(tempPath, path);
      onReplaced();
      await syncDirectory(dirname(path));
    } else {
      keepFileAsIs(path, sourceIdentity);
    }
    if (result.failure) console.warn(`[Compressor] Lap ${lap.lapId} keeps loading whole: ${result.failure}`);
    const key = lapSliceIndexKey(lap.gameId, await fileIdentity(path), lap.frameByteOffset, lap.frameCount);
    await saveLapSliceIndex(lap.lapId, key, result.index, result.failure);
    return "done";
  } finally {
    await removeTemporaryFile(tempPath);
  }
}
