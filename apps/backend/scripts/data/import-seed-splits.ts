import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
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

export async function importSeedSplits(path: string, gameId: GameId, maxLaps?: number) {
  const scratch = await mkdtemp(join(tmpdir(), "raceiq-seed-split-"));
  try {
    const worker = Bun.spawn([process.execPath, join(import.meta.dir, "prepare-seed-splits.ts"), path, gameId, scratch, ...(maxLaps === undefined ? [] : [String(maxLaps)])], {
      env: { ...process.env, DATA_DIR: scratch },
      stdout: "inherit",
      stderr: "inherit",
    });
    const exitCode = await worker.exited;
    if (exitCode !== 0) throw new Error(`Could not prepare splits for ${path} (exit ${exitCode})`);
    const prepared: PreparedSeedFixture = JSON.parse(await readFile(join(scratch, "fixture-result.json"), "utf8"));
    return await publishSeedSplits(prepared, gameId);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function publishSeedSplits(prepared: PreparedSeedFixture, gameId: GameId) {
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
    for (const sessionId of sessionIds) {
      await reconcileSessionResult(sessionId, gameId);
      await processDashboardSession(sessionId);
    }
    return { packetCount: prepared.packetCount, laps: importedLaps, sessionIds };
}
