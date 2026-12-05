import "./seed-conversion-process";
import { randomUUID } from "node:crypto";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { GameId } from "@raceiq/shared/games/ids";
import type { PublishedManifest } from "@raceiq/capture-splitting";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { developmentReleaseFeatures } from "@raceiq/tooling-release/release/development-release-features";
import { readRecordingFixtureIndex, recordingFixtureFrames } from "@raceiq/tooling-data/data/recording-fixture";
import { registerSeedIRacingFrames } from "@raceiq/tooling-data/data/seed-db-iracing";
import { decodeLMUSourceFrame } from "@raceiq/capture-formats/lmu/source-frame";
import { isLMUPartitionPrimary } from "@raceiq/capture-formats/lmu/partition";
import { getSessionCaptureSourceRevision } from "@raceiq/backend-core/db/session-queries";
import { resolveDataDir } from "@raceiq/backend-core/runtime/config/data-dir";
import { replaySeedFrames, type ReplaySession, type ReplayLap, type ReplayCar, type ReplayTrack } from "./seed-replay";
import { iterateSessionCaptureRecordsFromSource, loadCaptureManifest } from "@raceiq/backend-core/session-capture/source-loader";
import { stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { initServerGameAdapters } from "../../src/games/init";
import { runSessionCaptureSplit } from "../../src/session-capture/split-runner";

async function detectSeedFixture(path: string, gameId: GameId, maxLaps?: number) {
  const index = await readRecordingFixtureIndex(path);
  if (index.gameId !== gameId) throw new Error(`Expected ${gameId} recording in ${path}`);
  const records = recordingFixtureFrames(path, index);
  async function* nativeFrames() {
    for await (const { frame } of records) yield frame;
  }
  if (gameId === "iracing") {
    const cars: ReplayCar[] = [], tracks: ReplayTrack[] = [];
    const frames = registerSeedIRacingFrames(nativeFrames(), async ({ carId, carName, trackId, trackName }) => {
      if (carId >= 0 && carName) cars.push({ gameId, carId: String(carId), name: carName });
      if (trackId >= 0 && trackName) tracks.push({ gameId, trackId: String(trackId), name: trackName });
    });
    const result = await replaySeedFrames(frames, gameId);
    for (const car of cars) result.capture.cars.set(car.carId, car);
    for (const track of tracks) result.capture.tracks.set(track.trackId, track);
    return result;
  }
  if (gameId !== "lmu") return replaySeedFrames(records, gameId);
  try {
    const first = await records.next();
    const native = first.done ? null : decodeLMUSourceFrame(first.value.frame);
    if (!native) throw new Error(`Invalid LMU source frame in ${path}`);
    const retained = native.schemaVersion === 2 || native.schemaVersion === 3;
    async function* source() {
      if (!first.done) yield first.value;
      yield* records;
    }
    return await replaySeedFrames(source(), gameId, retained, maxLaps);
  } finally {
    await records.return(undefined);
  }
}

export interface PreparedSeedFixture {
  packetCount: number;
  sessions: Array<{
    session: ReplaySession;
    laps: ReplayLap[];
    manifestPath: string | null;
    manifest: Extract<PublishedManifest, { version: 3 }> | null;
  }>;
  cars: ReplayCar[];
  tracks: ReplayTrack[];
}

async function prepareSeedSplits(path: string, gameId: GameId, maxLaps?: number): Promise<PreparedSeedFixture> {
  const { capture, packetCount } = await detectSeedFixture(path, gameId, maxLaps);
  if (!capture.sessions.length) throw new Error(`No ${gameId} telemetry detected in ${path}`);
  const preparedSessions: PreparedSeedFixture["sessions"] = [];
  for (const session of capture.sessions) {
    const sessionLaps = Array.from(capture.laps.values()).filter(lap => lap.sessionId === session.id);
    const rawFile = session.rawFile;
    if (!rawFile && sessionLaps.length) throw new Error(`Missing capture for detected session ${session.id}`);
    const source = { ...session, source: null, gameId, rawFile: rawFile! };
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
    packetCount,
    sessions: preparedSessions,
    cars: [...capture.cars.values()],
    tracks: [...capture.tracks.values()],
  };
}

if (import.meta.main) {
  const [path, game, directory, maxLapsArg] = process.argv.slice(2);
  if (!path || !game || !directory || directory !== resolveDataDir()) throw new Error("Expected fixture, game, and isolated seed directory");
  const maxLaps = maxLapsArg === undefined ? undefined : Number(maxLapsArg);
  if (maxLaps !== undefined && (!Number.isInteger(maxLaps) || maxLaps < 1)) throw new Error(`Invalid lap limit: ${maxLapsArg}`);
  try {
    initGameAdapters(developmentReleaseFeatures);
    initServerGameAdapters(developmentReleaseFeatures);
    await writeFile(join(directory, "fixture-result.json"), JSON.stringify(await prepareSeedSplits(path, game as GameId, maxLaps)), { flag: "wx" });
  } finally {
    stopMaintenanceTasks();
  }
}
