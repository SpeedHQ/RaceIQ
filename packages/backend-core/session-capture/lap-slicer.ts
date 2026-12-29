import { lstat, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Manifest } from "@raceiq/capture-splitting";
import { replaceFile, syncDirectory } from "@raceiq/capture-formats/session/durable-directory";
import { isCompactCaptureFile } from "@raceiq/capture-formats/session/compact-reader";
import { isGzipFile } from "@raceiq/capture-formats/session/stored-file";
import type { GameId } from "@raceiq/shared/games/ids";
import { runWorkerJob } from "@raceiq/worker-pool/client";
import { WorkerJobError } from "@raceiq/worker-pool/job";
import { getLapSliceIndexKeys, saveLapSliceIndex } from "../db/lap-slice-index-queries";
import { isSessionActive } from "../telemetry/live-pipeline";
import { fileIdentity } from "./gzip-swap";
import { lapSliceIndexKey, sameLapSliceIndexKey } from "./lap-slice-index";
import { lapSlicingJob, type LapSlicingResult } from "./lap-slice-job";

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

async function isSliceableFile(path: string, byteLength: number): Promise<boolean> {
  const info = await lstat(path).catch(() => null);
  return info !== null && info.isFile() && (await isGzipFile(path) || (info.size === byteLength && !await isCompactCaptureFile(Bun.file(path))));
}

/** Lap files of a bundle that have no current index, whether plain, gzipped as one stream or already sliced. */
export async function findLapsToSlice(directory: string, manifest: Manifest): Promise<LapToSlice[]> {
  const { gameId } = manifest;
  if (WHOLE_LAP_GAMES.has(gameId)) return [];
  const candidates: LapToSlice[] = [];
  for (const { kind, lapId, path, byteLength, ownedFrameByteOffset, ownedFrameCount } of manifest.chunks) {
    if (kind !== "lap" || !lapId || ownedFrameByteOffset === undefined || ownedFrameCount === undefined) continue;
    if (basename(path) !== path || !path.endsWith(".bin") || failedPaths.has(join(directory, path))) continue;
    candidates.push({ lapId: Number(lapId), gameId, path: join(directory, path), byteLength, frameByteOffset: ownedFrameByteOffset, frameCount: ownedFrameCount });
  }
  const keys = await getLapSliceIndexKeys(candidates.map(({ lapId }) => lapId));
  const pending: LapToSlice[] = [];
  for (const lap of candidates) {
    const stored = keys.get(lap.lapId);
    if (stored === undefined || !await isSliceableFile(lap.path, lap.byteLength)) continue;
    if (!stored || !sameLapSliceIndexKey(stored, lapSliceIndexKey(gameId, await fileIdentity(lap.path), lap.frameByteOffset, lap.frameCount))) pending.push(lap);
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
  const tempPath = `${path}.${crypto.randomUUID()}.gz.tmp`;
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
    }
    if (result.failure) console.warn(`[Compressor] Lap ${lap.lapId} keeps loading whole: ${result.failure}`);
    const key = lapSliceIndexKey(lap.gameId, await fileIdentity(path), lap.frameByteOffset, lap.frameCount);
    await saveLapSliceIndex(lap.lapId, key, result.index, result.failure);
    return "done";
  } finally {
    await rm(tempPath, { force: true }).catch((error) => {
      console.error(`[Compressor] Failed to remove temporary file ${tempPath}:`, error);
    });
  }
}
