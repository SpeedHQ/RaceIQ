import { randomUUID } from "node:crypto";
import { constants, mkdtempSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { eq } from "drizzle-orm";
import type { GameId } from "@raceiq/shared/games/ids";
import { db } from "@raceiq/backend-core/db/index";
import { discoveredCars, discoveredTracks, laps, sessions } from "@raceiq/backend-core/db/schema";
import { hydrateDiscoveredAcEvoCars } from "@raceiq/backend-core/db/discovered-cars";
import { hydrateDiscoveredAcEvoTracks } from "@raceiq/backend-core/db/discovered-tracks";
import { withDatabaseWrite } from "@raceiq/backend-core/db/write-coordination";
import { reconcileSessionResult } from "@raceiq/backend-core/race-results/reconcile";
import { resolveRecordingGameDirectory } from "@raceiq/backend-core/runtime/config/recording-directory";
import { processDashboardSession } from "@raceiq/backend-core/session-capture/dashboard-processor";
import { SEED_MARKER } from "@raceiq/tooling-data/data/seed-db-options";
import type { PreparedSeedFixture } from "./prepare-seed-splits";

// Preparation workers are isolated processes with their own scratch DATA_DIR, so they run concurrently.
const workerSlots = Math.max(1, availableParallelism() - 1);
let activeWorkers = 0;
const waitingWorkers: Array<() => void> = [];

async function acquireWorkerSlot(): Promise<void> {
  if (activeWorkers < workerSlots) {
    activeWorkers++;
    return;
  }
  const { promise, resolve } = Promise.withResolvers<void>();
  waitingWorkers.push(resolve);
  await promise;
}

function releaseWorkerSlot(): void {
  const next = waitingWorkers.shift();
  if (next) next();
  else activeWorkers--;
}

export interface PublishedSeedFixture {
  packetCount: number;
  laps: { lapId: number; isValid: boolean }[];
  sessionIds: number[];
  /** Reconciles results and dashboard projections; independent of opponent indexing, so it may overlap it. */
  finalize(): Promise<void>;
}

export interface SeedSplitPreparation {
  /** Publishes the prepared fixture into the live database; call in fixture order so row ids stay stable. */
  publish(): Promise<PublishedSeedFixture>;
  /** Stops the worker if still running and removes its scratch directory. */
  dispose(): Promise<void>;
}

/** Starts replaying and splitting a fixture in a worker process; publication stays with the caller. */
export function prepareSeedSplits(path: string, gameId: GameId, maxLaps?: number): SeedSplitPreparation {
  const scratch = mkdtempSync(join(tmpdir(), "raceiq-seed-split-"));
  let worker: Bun.Subprocess | null = null;
  let disposed = false;
  const prepared = (async () => {
    await acquireWorkerSlot();
    try {
      if (disposed) throw new Error(`Seed preparation cancelled for ${path}`);
      worker = Bun.spawn([process.execPath, join(import.meta.dir, "prepare-seed-splits.ts"), path, gameId, scratch, ...(maxLaps === undefined ? [] : [String(maxLaps)])], {
        env: { ...process.env, DATA_DIR: scratch },
        stdout: "inherit",
        stderr: "inherit",
      });
      const exitCode = await worker.exited;
      if (exitCode !== 0) throw new Error(`Could not prepare splits for ${path} (exit ${exitCode})`);
      return JSON.parse(await readFile(join(scratch, "fixture-result.json"), "utf8")) as PreparedSeedFixture;
    } finally {
      releaseWorkerSlot();
    }
  })();
  // Failures surface through publish(); a fixture disposed before publication must not raise an unhandled rejection.
  prepared.catch(() => {});
  return {
    publish: async () => publishSeedSplits(await prepared, gameId),
    dispose: async () => {
      disposed = true;
      worker?.kill();
      await prepared.catch(() => {});
      await rm(scratch, { recursive: true, force: true });
    },
  };
}

async function publishSeedSplits(prepared: PreparedSeedFixture, gameId: GameId): Promise<PublishedSeedFixture> {
    const written = new Set<string>();
    const sessionIds: number[] = [];
    const importedLaps: { lapId: number; isValid: boolean }[] = [];
    try {
      await withDatabaseWrite(() => db.transaction(async (tx) => {
        for (const car of prepared.cars) await tx.insert(discoveredCars).values(car).onConflictDoNothing().run();
        for (const track of prepared.tracks) await tx.insert(discoveredTracks).values(track).onConflictDoNothing().run();
        for (const entry of prepared.sessions) {
          const { id: _, rawFile, captureManifestFile: __, ...session } = entry.session;
          const { id: sessionId } = await tx.insert(sessions).values({ ...session, notes: SEED_MARKER }).returning({ id: sessions.id }).get();
          sessionIds.push(sessionId);
          const root = resolveRecordingGameDirectory(gameId, session.ownership);
          await mkdir(root, { recursive: true });
          let publishedRaw = null;
          let publishedManifest = null;
          const { manifest, manifestPath } = entry;
          const direct = manifestPath !== null && rawFile === manifestPath;
          if (rawFile && !direct) {
            publishedRaw = join(root, basename(rawFile));
            await copyFile(rawFile, publishedRaw, constants.COPYFILE_EXCL);
            written.add(publishedRaw);
          }
          const lapChunks = new Map(manifest?.chunks.flatMap(chunk => chunk.lapId == null ? [] : [[chunk.lapId, chunk]]));
          const boundChunks = manifest?.chunks.filter(chunk => chunk.lapId != null).length ?? 0;
          if (entry.session.gameId !== gameId || boundChunks !== entry.laps.length || lapChunks.size !== boundChunks) {
            throw new Error(`Invalid prepared lap bindings for session ${entry.session.id}`);
          }
          const lapIds = new Map<string, string>();
          for (const { id, sessionId: _, ...lap } of entry.laps) {
            const chunk = lapChunks.get(String(id));
            if (lapIds.has(String(id)) || chunk?.ownedFrameCount == null || _ !== entry.session.id) {
              throw new Error(`No unique prepared split for lap ${id}`);
            }
            const { id: lapId } = await tx.insert(laps).values({
              ...lap,
              sessionId,
              captureChunkId: chunk.id,
              sourceFrameCount: chunk.ownedFrameCount,
            }).returning({ id: laps.id }).get();
            lapIds.set(String(id), String(lapId));
            importedLaps.push({ lapId, isValid: lap.isValid });
          }
          if (manifest && manifestPath) {
            const directory = direct ? join(root, basename(dirname(manifestPath)))
              : join(root, `session-${sessionId}`, `${randomUUID()}-1-${manifest.sourceRevision}`);
            await mkdir(dirname(directory), { recursive: true });
            await mkdir(directory);
            written.add(directory);
            for (const chunk of manifest.chunks) await copyFile(join(dirname(manifestPath), chunk.path), join(directory, chunk.path));
            if (manifest.opponentCompanion) {
              const file = manifest.opponentCompanion.file;
              await copyFile(join(dirname(manifestPath), file), join(directory, file));
            }
            publishedManifest = join(directory, basename(manifestPath));
            const chunks = manifest.chunks.map(chunk => chunk.lapId == null ? chunk : { ...chunk, lapId: lapIds.get(chunk.lapId)! });
            await writeFile(publishedManifest, JSON.stringify({ ...manifest, chunks }), { flag: "wx" });
            if (direct) publishedRaw = publishedManifest;
          }
          await tx.update(sessions).set({
            rawFile: publishedRaw,
            captureManifestFile: publishedManifest,
            captureLayoutVersion: publishedManifest ? 1 : null,
          }).where(eq(sessions.id, sessionId)).run();
        }
      }));
    } catch (error) {
      for (const path of written) await rm(path, { recursive: true, force: true });
      throw error;
    }
    if (gameId === "ac-evo") await Promise.all([hydrateDiscoveredAcEvoCars(), hydrateDiscoveredAcEvoTracks()]);
    return {
      packetCount: prepared.packetCount,
      laps: importedLaps,
      sessionIds,
      finalize: async () => {
        for (const sessionId of sessionIds) {
          await reconcileSessionResult(sessionId, gameId);
          await processDashboardSession(sessionId);
        }
      },
    };
}
