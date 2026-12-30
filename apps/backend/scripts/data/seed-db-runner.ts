import { ROOT_DIR } from "@raceiq/runtime-config/paths";
import { db, closeDb } from "@raceiq/db";
import { initDb } from "@raceiq/db/init";
import { createReadStream, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { createGunzip } from "node:zlib";
import { commitStagedIbt, stageIbtUpload } from "../../src/imports/iracing-ibt";
import { importSessionBin } from "@raceiq/backend-core/session-capture/import-capture";
import { importSessionFrames } from "@raceiq/backend-core/session-capture/import-pipeline";
import {
  decompressIfGzipSync,
  iterateSessionCaptureRecords,
  SESSION_SEGMENT_BOUNDARY,
  SESSION_SEGMENT_CONTEXT,
  SESSION_SEGMENT_CONTEXT_END,
} from "@raceiq/capture-formats/session/framing";
import { SparseSessionRecorderAdapter } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { convertSeedFramesToSparse } from "@raceiq/tooling-data/data/seed-capture-conversion";
import { hasKunosDumpMagic } from "@raceiq/capture-formats/kunos/dump";
import { LMU_DUMP_LEGACY_VERSION, LMU_DUMP_MAGIC, LMU_DUMP_RAW_MEMORY_TYPE, LMU_DUMP_VERSION } from "@raceiq/capture-formats/lmu/dump-decoder";
import { LMU_MAX_SOURCE_FRAME_SIZE } from "@raceiq/capture-formats/lmu/frame-header";
import { decodeLMUSourceFrame } from "@raceiq/capture-formats/lmu/source-frame";
import { readAMS2DumpFrames } from "@raceiq/capture-formats/ams2/dump";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../src/games/init";
import { profiles, sessions } from "@raceiq/db/schema";
import { eq, inArray, like, and } from "drizzle-orm";
import { stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { assertSafeTarget, seedRowCount } from "@raceiq/tooling-data/data/seed-db-safety";
import { seedIRacingSession } from "@raceiq/tooling-data/data/seed-db-iracing";
import { insertDemoChats, insertDemoRows, markOnboardingComplete, repairDemoDashboardAttribution } from "@raceiq/tooling-data/data/seed-db-demo";
import { seedSnapshotState } from "@raceiq/tooling-data/data/seed-snapshot";
import { removeSeedData } from "@raceiq/tooling-data/data/seed-db-reset";
import { FIXTURES } from "@raceiq/test-support/data/fixture-paths";
import { NAVARRA_IBT, navarraIbt } from "@raceiq/test-support/data/navarra-ibt";
import { pullRemoteFixtures, remoteFixturePaths } from "@raceiq/test-support/data/remote-fixtures";
import { PROFILE_NAME, parseOptions, SEED_MARKER } from "@raceiq/test-support/data/seed-db-options";
import { dumpSourceFrames } from "@raceiq/test-support/data/dump-source-frames";
import type { GameId } from "@raceiq/shared/games/ids";
import { combineRecordingParts } from "@raceiq/backend-core/session-capture/combine-recording-parts";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { notifyDriverProfileLap } from "../../src/driver-profile/runner";
import { reconcileLmuOpponentIndexes, stopLmuOpponentIndexRuntime } from "@raceiq/backend-core/session-capture/lmu-opponent-index-runtime";
import { prepareSeedSplits, type SeedSplitPreparation } from "./import-seed-splits";
import { backfillLapConditions } from "@raceiq/race-strategy-core/server/lap-conditions-backfill";
import { backfillSessionStrategies } from "@raceiq/race-strategy-core/server/strategy-backfill";

const REMOTE_FIXTURES = new Set(remoteFixturePaths(ROOT_DIR));
import { link, mkdir, unlink } from "node:fs/promises";
import { resolveRecordingDirectory } from "@raceiq/runtime-config/recording-directory";

async function placeSeedRecordingsInLegacyLayout(): Promise<void> {
  const root = resolveRecordingDirectory();
  const rows = await db.select({ gameId: sessions.gameId, rawFile: sessions.rawFile })
    .from(sessions).where(like(sessions.notes, `%${SEED_MARKER}%`)).all();
  const moved = new Set<string>();
  for (const row of rows) {
    if (!row.rawFile || moved.has(row.rawFile)) continue;
    const source = resolve(row.rawFile);
    const parts = relative(root, source).split(sep);
    if (parts.length === 2 && parts[0] === row.gameId) continue;
    if (parts.length !== 3 || parts[0] !== row.gameId || !["own", "others"].includes(parts[1]!)) {
      throw new Error(`Seed recording is outside the organized recording layout: ${source}`);
    }
    const destination = join(root, row.gameId, basename(source));
    await mkdir(join(root, row.gameId), { recursive: true });
    await link(source, destination);
    try {
      await db.update(sessions).set({ rawFile: destination })
        .where(and(eq(sessions.rawFile, row.rawFile), like(sessions.notes, `%${SEED_MARKER}%`))).run();
    } catch (error) {
      await unlink(destination);
      throw error;
    }
    await unlink(source);
    moved.add(row.rawFile);
  }
  console.log(`[DB Seed] Legacy recording layout ready: ${moved.size} files moved. Open RaceIQ to organize recordings.`);
}

async function* streamLMUSeedFrames(path: string): AsyncGenerator<Buffer> {
  const source = createReadStream(path);
  const stream = path.toLowerCase().endsWith(".gz") ? source.pipe(createGunzip({ chunkSize: 512 * 1024 })) : source;
  let pending = Buffer.alloc(0);
  let headerRead = false;
  let count = 0;
  let declaredCount = 0;
  let offset = 0;
  for await (const chunk of stream) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    if (!headerRead) {
      if (pending.length < 16) continue;
      if (!pending.subarray(0, 8).equals(LMU_DUMP_MAGIC) ||
          ![LMU_DUMP_LEGACY_VERSION, LMU_DUMP_VERSION].includes(pending.readUInt32LE(8))) {
        throw new Error(`Invalid LMU seed recording: ${path}`);
      }
      declaredCount = pending.readUInt32LE(12);
      headerRead = true;
      offset = 16;
    }
    while (offset + 5 <= pending.length && (!declaredCount || count < declaredCount)) {
      const type = pending.readUInt8(offset);
      const size = pending.readUInt32LE(offset + 1);
      const raw = type === LMU_DUMP_RAW_MEMORY_TYPE;
      if (!raw && (type !== 0 || size === 0 || size > LMU_MAX_SOURCE_FRAME_SIZE)) {
        throw new Error(`Invalid LMU seed frame ${count}`);
      }
      if (offset + 5 + size > pending.length) break;
      offset += 5;
      const frame = pending.subarray(offset, offset + size);
      offset += size;
      count++;
      // Raw game-memory records are for reprocessing; seeding uses the processed frames.
      if (!raw) yield frame;
    }
    pending = pending.subarray(offset);
    offset = 0;
  }
  if (!headerRead || (declaredCount && count < declaredCount)) {
    throw new Error(`Truncated LMU seed recording: ${path}`);
  }
}

async function importLMUSeedFrames(frames: AsyncGenerator<Buffer>, path: string) {
  try {
    const first = await frames.next();
    if (first.done) throw new Error(`No LMU source frames in ${path}`);
    const native = decodeLMUSourceFrame(first.value);
    if (!native) throw new Error(`Invalid LMU source frame in ${path}`);
    const partitioned = native.schemaVersion === 2 || native.schemaVersion === 3;
    async function* source() {
      yield first.value;
      yield* frames;
    }
    return await importSessionFrames(source(), "lmu", {
      notifyDriverProfile: false,
      opponentRetention: partitioned ? "retained" : undefined,
      recorder: partitioned ? undefined : new SparseSessionRecorderAdapter("mine", {}, "offline"),
    });
  } finally {
    await frames.return(undefined);
  }
}

function* seedCaptureFrames(game: GameId, path: string) {
  const bytes = decompressIfGzipSync(readFileSync(path));
  if (hasKunosDumpMagic(bytes)) {
    yield* dumpSourceFrames(game, bytes);
    return;
  }
  for (const record of iterateSessionCaptureRecords(bytes)) {
    if (record.kind === "frame") {
      yield record.frameTimeMs === undefined
        ? record.frame
        : { frame: record.frame, frameTimeMs: record.frameTimeMs };
    } else if (record.kind === "segment-boundary") {
      yield SESSION_SEGMENT_BOUNDARY;
    } else if (record.kind === "segment-context") {
      yield SESSION_SEGMENT_CONTEXT;
    } else {
      yield SESSION_SEGMENT_CONTEXT_END;
    }
  }
}
async function gameSessionIds(game: GameId): Promise<number[]> {
  const rows = await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.gameId, game)).all();
  return rows.map((row) => row.id);
}

async function reconcileSeedLmuOpponentIndexes(): Promise<number> {
  const indexStartedAt = performance.now();
  const result = await reconcileLmuOpponentIndexes({ awaitPreparation: true });
  if (result === "pending") {
    console.log("[DB Seed] Opponent index pending; publication deferred for recording activity.");
  }
  return performance.now() - indexStartedAt;
}


async function main(): Promise<void> {
  const seedStartedAt = performance.now();
  let importDurationMs = 0;
  const options = parseOptions();
  await initDb();
  initGameAdapters();
  initServerGameAdapters();
  registerDriverProfileLapNotifier(notifyDriverProfileLap);
  await assertSafeTarget(options.force);
  if (options.reset) await removeSeedData();
  if (await seedRowCount()) {
    const repaired = await repairDemoDashboardAttribution();
    if (repaired) console.log(`[DB Seed] Restored dashboard attribution for ${repaired} demo laps.`);
    if (options.legacyRecordings) await placeSeedRecordingsInLegacyLayout();
    markOnboardingComplete();
    if (seedSnapshotState.restored) await insertDemoChats();
    const indexDurationMs = await reconcileSeedLmuOpponentIndexes();
    const seedDurationMs = performance.now() - seedStartedAt;
    console.log(`[DB Seed] Durations: seed=${seedDurationMs.toFixed(1)}ms, import=0.0ms, index=${indexDurationMs.toFixed(1)}ms.`);
    console.log("[DB Seed] Seed data already exists; nothing to do.");
    return;
  }

  const importedLapIds: number[] = [];
  let deferredFinalize: (() => Promise<void>) | null = null;
  const excludedFixtures = new Set(options.excludedFixtures);
  const plan = options.games.map((game) => {
    return { game, fixtures: (options.fixtures ?? FIXTURES[game]).filter((fixture) => !excludedFixtures.has(fixture)) };
  });
  // The .ibt import runs on this thread, so it goes first, while workers prepare the recordings.
  plan.sort((a, b) => Number(b.game === "iracing") - Number(a.game === "iracing"));
  // Replay and splitting run in isolated workers, so every recording fixture prepares concurrently
  // (largest first, so the longest job never queues behind short ones); publication below stays in fixture order.
  const preparations = new Map<string, SeedSplitPreparation>();
  const recordingFixtures = plan.flatMap(({ game, fixtures }) => fixtures
    .filter((fixture) => basename(fixture) === "fixture.json")
    .map((fixture) => {
      const path = resolve(ROOT_DIR, fixture);
      const bytes = readdirSync(dirname(path)).reduce((sum, name) => sum + statSync(join(dirname(path), name)).size, 0);
      return { game, fixture, path, bytes };
    }));
  // LMU laps are the largest and everything after the import rereads each of them. The first one is an incomplete
  // out-lap, so two are the fewest that contain a valid lap.
  const lmuLapLimit = options.fixtures ? undefined : 2;
  let index: Promise<number>;
  try {
    for (const { game, fixture, path } of recordingFixtures.sort((a, b) => b.bytes - a.bytes)) {
      preparations.set(`${game}\0${fixture}`, prepareSeedSplits(path, game, game === "lmu" ? lmuLapLimit : undefined));
    }
    const lastPrepared = plan.flatMap(({ game, fixtures }) => fixtures.map((fixture) => `${game}\0${fixture}`))
      .findLast((key) => preparations.has(key));
    for (const { game, fixtures } of plan) {
      if (fixtures.length === 0) {
        console.log(`[DB Seed] ${game}: skipped; no recording fixtures are configured.`);
        continue;
      }
      for (const fixture of fixtures) {
        const key = `${game}\0${fixture}`;
        const preparation = preparations.get(key);
        if (preparation) {
          const started = performance.now();
          const result = await preparation.publish();
          // The final publication's processing overlaps opponent indexing below; earlier ones overlap remaining preparation.
          // Indexing asks this thread for admission on every source read, so LMU processing must not occupy it meanwhile.
          if (key === lastPrepared) deferredFinalize = () => result.finalize(game === "lmu");
          else await result.finalize();
          if (!result.sessionIds.length) throw new Error(`No ${game} telemetry imported from ${fixture}`);
          if (game !== "iracing") importedLapIds.push(...result.laps.filter(lap => lap.isValid).map(lap => lap.lapId));
          importDurationMs += performance.now() - started;
          console.log(`[DB Seed] ${game}: ${result.packetCount} packets, ${result.laps.length} laps from ${fixture}`);
          continue;
        }
        const partMatch = /^(.*)\.part(\d+)$/i.exec(fixture);
        if (partMatch && Number(partMatch[2]) !== 1) continue;
        const parts = partMatch
          ? fixtures.filter((path) => {
              const match = /^(.*)\.part\d+$/i.exec(path);
              return match?.[1]?.toLowerCase() === partMatch[1]!.toLowerCase();
            })
          : [fixture];
        const partPaths = parts.map((path) => resolve(ROOT_DIR, path));
        const remoteParts = parts.filter((path) => REMOTE_FIXTURES.has(path));
        if (remoteParts.length > 0) await pullRemoteFixtures(remoteParts);
        const combined = partMatch ? await combineRecordingParts(partPaths) : null;
        const fixturePath = combined?.path ?? partPaths[0]!;
        try {
          if (game === "iracing") {
            if (!fixturePath.toLowerCase().endsWith(".ibt")) {
              await seedIRacingSession(fixturePath);
              continue;
            }
            const existingSessionIds = new Set(await gameSessionIds(game));
            const upload = fixture === NAVARRA_IBT && !options.fixtures ? new Blob([navarraIbt(ROOT_DIR, "twoValid")]) : Bun.file(fixturePath);
            const staged = await stageIbtUpload(upload.stream(), basename(fixturePath));
            if (!staged.token) throw new Error(`iRacing seed fixture cannot be imported: ${staged.preview.reason ?? fixturePath}`);
            const result = await commitStagedIbt(staged.token, "mine", { notifyDriverProfile: false });
            const createdSessionIds = (await gameSessionIds(game)).filter((id) => !existingSessionIds.has(id));
            if (createdSessionIds.length === 0) throw new Error(`No iRacing telemetry imported from ${fixturePath}`);
            await db.update(sessions).set({ notes: SEED_MARKER }).where(inArray(sessions.id, createdSessionIds)).run();
            importedLapIds.push(...result.laps.filter((lap) => lap.isValid).map((lap) => lap.lapId));
            console.log(`[DB Seed] iracing: ${result.laps.length} laps from ${fixture}`);
            continue;
          }
          const existingSessionIds = new Set(await gameSessionIds(game));
          console.log(`[DB Seed] ${game}: ${game === "lmu" ? "streaming" : "converting"} ${fixture} to sparse storage...`);
          const importStartedAt = performance.now();
          const converted = game === "lmu" ? null : await convertSeedFramesToSparse(
            game,
            game === "ams2" ? readAMS2DumpFrames(fixturePath) : seedCaptureFrames(game, fixturePath),
          );
          try {
            const importOptions = {
              notifyDriverProfile: false,
              recorder: new SparseSessionRecorderAdapter("mine", {}, "offline"),
            };
            const result = converted
              ? await importSessionBin(readFileSync(converted.path), game, importOptions)
              : await importLMUSeedFrames(streamLMUSeedFrames(fixturePath), fixturePath);
            importDurationMs += performance.now() - importStartedAt;
            const seededSessionIds = (await gameSessionIds(game)).filter((id) => !existingSessionIds.has(id));
            if (seededSessionIds.length === 0) {
              throw new Error(`No ${game} telemetry imported from ${fixturePath}`);
            }
            await db.update(sessions).set({ notes: SEED_MARKER }).where(inArray(sessions.id, seededSessionIds)).run();
            importedLapIds.push(...result.laps.filter((lap) => lap.isValid).map((lap) => lap.lapId));
            console.log(`[DB Seed] ${game}: ${result.packetCount} packets, ${result.laps.length} laps from ${fixture}`);
          } finally {
            converted?.cleanup();
          }
        } finally {
          combined?.cleanup();
        }
      }
    }
    // Opponent indexing reads only session and lap rows, so its worker overlaps the last result and dashboard processing.
    index = reconcileSeedLmuOpponentIndexes();
    index.catch(() => {});
    await deferredFinalize?.();
  } finally {
    await Promise.all([...preparations.values()].map((preparation) => preparation.dispose()));
  }
  const profile = await db.insert(profiles).values({ name: PROFILE_NAME }).returning({ id: profiles.id }).get();
  if (importedLapIds.length) {
    console.log(`[DB Seed] Adding demo rows for ${importedLapIds.length} imported laps.`);
    await insertDemoRows(profile.id, importedLapIds);
    console.log("[DB Seed] Demo rows ready.");
  }
  await repairDemoDashboardAttribution();
  if (options.legacyRecordings) await placeSeedRecordingsInLegacyLayout();
  markOnboardingComplete();
  // Seeded databases ship with strategy history and lap conditions so every server start skips the full recording backfills.
  console.log("[DB Seed] Strategy backfill:", await backfillSessionStrategies());
  console.log("[DB Seed] Lap conditions backfill:", await backfillLapConditions());
  const indexDurationMs = await index;
  const seedDurationMs = performance.now() - seedStartedAt;
  console.log(`[DB Seed] Durations: seed=${seedDurationMs.toFixed(1)}ms, import=${importDurationMs.toFixed(1)}ms, index=${indexDurationMs.toFixed(1)}ms.`);
  console.log(`[DB Seed] Seed complete: ${importedLapIds.length} valid laps, ${options.games.join(", ")}.`);
}

try {
  await main();
} finally {
  stopMaintenanceTasks();
  await stopLmuOpponentIndexRuntime();
  closeDb();
}
