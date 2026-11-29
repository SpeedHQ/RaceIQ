import { randomUUID } from "node:crypto";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { eq, inArray } from "drizzle-orm";
import type { GameId } from "@raceiq/shared/games/ids";
import type { PublishedManifest } from "@raceiq/capture-splitting";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { developmentReleaseFeatures } from "@raceiq/tooling-release/release/development-release-features";
import { readRecordingFixtureIndex, recordingFixtureFrames } from "@raceiq/tooling-data/data/recording-fixture";
import { registerSeedIRacingFrames } from "@raceiq/tooling-data/data/seed-db-iracing";
import { decodeLMUSourceFrame } from "@raceiq/capture-formats/lmu/source-frame";
import { isLMUPartitionPrimary } from "@raceiq/capture-formats/lmu/partition";
import { initDb, closeDb, readDb } from "@raceiq/backend-core/db/index";
import { getSessionCaptureSourceRevision } from "@raceiq/backend-core/db/session-queries";
import { discoveredCars, discoveredTracks, laps, sessions } from "@raceiq/backend-core/db/schema";
import { resolveDataDir } from "@raceiq/backend-core/runtime/config/data-dir";
import { importSessionFrames } from "@raceiq/backend-core/session-capture/import-pipeline";
import { iterateSessionCaptureRecordsFromSource, loadCaptureManifest } from "@raceiq/backend-core/session-capture/source-loader";
import { stopLmuOpponentIndexRuntime } from "@raceiq/backend-core/session-capture/lmu-opponent-index-runtime";
import { SparseSessionRecorderAdapter } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { initServerGameAdapters } from "../../src/games/init";
import { runSessionCaptureSplit } from "../../src/session-capture/split-runner";

export async function detectSeedFixture(path: string, gameId: GameId, legacy: boolean) {
  const index = await readRecordingFixtureIndex(path);
  if (index.gameId !== gameId) throw new Error(`Expected ${gameId} recording in ${path}`);
  const records = recordingFixtureFrames(path, index);
  const options = { notifyDriverProfile: false, enqueueCaptureSplits: legacy };
  const recorder = new SparseSessionRecorderAdapter("mine", {}, "offline");
  async function* nativeFrames() {
    for await (const { frame } of records) yield frame;
  }
  if (gameId !== "lmu") {
    return importSessionFrames(gameId === "iracing" ? registerSeedIRacingFrames(nativeFrames()) : records, gameId, { ...options, recorder });
  }
  try {
    const first = await records.next();
    const native = first.done ? null : decodeLMUSourceFrame(first.value.frame);
    if (!native) throw new Error(`Invalid LMU source frame in ${path}`);
    const retained = !legacy && (native.schemaVersion === 2 || native.schemaVersion === 3);
    async function* source() {
      if (!first.done) yield first.value;
      yield* records;
    }
    return await importSessionFrames(source(), gameId, retained ? { ...options, opponentRetention: "retained" } : { ...options, recorder });
  } finally {
    await records.return(undefined);
  }
}

export interface PreparedSeedFixture {
  packetCount: number;
  sessions: Array<{
    session: typeof sessions.$inferSelect;
    laps: Array<typeof laps.$inferSelect>;
    manifestPath: string | null;
    manifest: Extract<PublishedManifest, { version: 3 }> | null;
  }>;
  cars: Array<typeof discoveredCars.$inferSelect>;
  tracks: Array<typeof discoveredTracks.$inferSelect>;
}

async function prepareSeedSplits(path: string, gameId: GameId): Promise<PreparedSeedFixture> {
  const result = await detectSeedFixture(path, gameId, false);
  if (!result.sessionIds.length) throw new Error(`No ${gameId} telemetry detected in ${path}`);
  const sessionRows = await readDb.select().from(sessions).where(inArray(sessions.id, result.sessionIds)).orderBy(sessions.id).all();
  const preparedSessions: PreparedSeedFixture["sessions"] = [];
  for (const session of sessionRows) {
    const sessionLaps = await readDb.select().from(laps).where(eq(laps.sessionId, session.id)).orderBy(laps.id).all();
    const rawFile = session.rawFile;
    if (!rawFile && sessionLaps.length) throw new Error(`Missing capture for detected session ${session.id}`);
    const source = { ...session, gameId, rawFile: rawFile! };
    let manifest = null;
    let manifestPath = session.captureManifestFile;
    if (manifestPath) {
      const existing = await loadCaptureManifest(manifestPath);
      if (existing.version !== 3 || existing.gameId !== gameId) throw new Error(`Invalid prepared capture ${manifestPath}`);
      for await (const record of iterateSessionCaptureRecordsFromSource(source, { strict: true })) {
        if (existing.opponentRetention === "retained" && record.kind === "frame" && isLMUPartitionPrimary(record.frame)) {
          throw new Error(`Incomplete LMU opponent data in ${manifestPath}`);
        }
      }
      manifest = existing;
    } else if (rawFile && sessionLaps.length) {
      const windows = sessionLaps.map(lap => {
        if (lap.rawByteOffset == null || !lap.rawFrameCount) throw new Error(`Missing capture window for lap ${lap.id}`);
        return { lapId: String(lap.id), lapNumber: lap.lapNumber, startByteOffset: lap.rawByteOffset, frameCount: lap.rawFrameCount };
      }).sort((a, b) => a.startByteOffset - b.startByteOffset);
      const sourceRevision = getSessionCaptureSourceRevision(await stat(rawFile), windows, gameId);
      const outputDirectory = join(resolveDataDir(), "prepared", `${session.id}`);
      const split = await runSessionCaptureSplit({ jobId: randomUUID(), attemptId: 1, sourceRevision, outputDirectory, source, windows });
      if (split.version !== 3) throw new Error(`Expected physical lap splits for session ${session.id}`);
      manifest = split;
      manifestPath = join(outputDirectory, "manifest.json");
    }
    if (manifest) {
      const bindings = new Set(manifest.chunks.filter(chunk => chunk.lapId != null).map(chunk => chunk.lapId));
      if (bindings.size !== sessionLaps.length || sessionLaps.some(lap => !bindings.has(String(lap.id)))) {
        throw new Error(`Incomplete split bindings for session ${session.id}`);
      }
    }
    preparedSessions.push({ session, laps: sessionLaps, manifestPath, manifest });
  }
  return {
    packetCount: result.packetCount,
    sessions: preparedSessions,
    cars: await readDb.select().from(discoveredCars).all(),
    tracks: await readDb.select().from(discoveredTracks).all(),
  };
}

if (import.meta.main) {
  const [path, game, directory] = process.argv.slice(2);
  if (!path || !game || !directory || directory !== resolveDataDir()) throw new Error("Expected fixture, game, and isolated seed directory");
  try {
    await initDb();
    initGameAdapters(developmentReleaseFeatures);
    initServerGameAdapters(developmentReleaseFeatures);
    await writeFile(join(directory, "fixture-result.json"), JSON.stringify(await prepareSeedSplits(path, game as GameId)), { flag: "wx" });
  } finally {
    stopMaintenanceTasks();
    await stopLmuOpponentIndexRuntime();
    closeDb();
  }
}
