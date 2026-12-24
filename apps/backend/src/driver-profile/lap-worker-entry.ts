import { parentPort } from "node:worker_threads";
import { summariseLapStyle } from "@raceiq/analysis-core/racing/analysis/laps/driving-style";
import { hydrateDiscoveredAcEvoCars, hydrateDiscoveredAcEvoTracks } from "@raceiq/backend-core/db/ac-evo-discovery";
import { getLapsByIds, type LapWithTelemetry } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheDelete } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { analyzeLap } from "@raceiq/backend-core/lap-analysis/metrics-store";
import { closeDb, readClient } from "@raceiq/db";
import { listDiscoveredCars } from "@raceiq/db/discovered-cars";
import { listDiscoveredTracks } from "@raceiq/db/discovered-tracks";
import { injectDiscoveredAMS2Identity } from "@raceiq/game-ams2-metadata/index";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { injectDiscoveredIRacingIdentity } from "@raceiq/game-iracing-metadata/index";
import { injectDiscoveredLMUIdentity } from "@raceiq/game-lmu-metadata/index";
import { featureFlags } from "@raceiq/runtime-config/feature-flags";
import { initServerGameAdapters } from "../games/init";
import { initMotecTargets } from "../games/motec-init";
import { MIN_TELEMETRY_FRAMES, type DriverLapRequest, type DriverLapResult, type DriverLapWork, type DriverLapWorkerMessage, type DriverLapWorkerReply } from "./lap-worker-protocol";

const port = parentPort!;

initGameAdapters(featureFlags().gt7);
initServerGameAdapters();
initMotecTargets();
const connectionReady = configureReadConnection();

async function configureReadConnection(): Promise<void> {
  await readClient.execute("PRAGMA busy_timeout = 5000");
  await readClient.execute("PRAGMA foreign_keys = ON");
  await readClient.execute("PRAGMA query_only = ON");
}

/** Runs before every lap: the main thread can discover cars and tracks while this worker is alive. */
async function hydrateDiscoveredIdentities(): Promise<void> {
  await hydrateDiscoveredAcEvoCars();
  await hydrateDiscoveredAcEvoTracks();
  injectDiscoveredIRacingIdentity(await listDiscoveredCars("iracing"), await listDiscoveredTracks("iracing"));
  injectDiscoveredLMUIdentity(await listDiscoveredCars("lmu"), await listDiscoveredTracks("lmu"));
  injectDiscoveredAMS2Identity(await listDiscoveredCars("ams2"), await listDiscoveredTracks("ams2"));
}

async function summarize(lap: LapWithTelemetry, work: DriverLapWork["work"]): Promise<DriverLapResult> {
  const frameCount = lap.telemetry.length;
  const parseError = lap.parseError ?? null;
  if (parseError || frameCount < MIN_TELEMETRY_FRAMES) return { lapId: lap.id, frameCount, parseError, style: null, analysis: null };
  return {
    lapId: lap.id,
    frameCount,
    parseError,
    style: summariseLapStyle(lap.telemetry, lap.gameId),
    analysis: work === "style" ? null : await analyzeLap(lap, work === "metrics"),
  };
}

async function processLaps({ laps }: DriverLapRequest): Promise<DriverLapResult[]> {
  await connectionReady;
  await hydrateDiscoveredIdentities();
  const workById = new Map(laps.map(({ lapId, work }) => [lapId, work]));
  try {
    const loaded = await getLapsByIds([...workById.keys()], {
      cacheTelemetry: false,
      processingByLapId: new Map(laps.map(({ lapId }) => [lapId, { state: "ready", stage: null, error: null }])),
    });
    const results: DriverLapResult[] = [];
    for (const lap of loaded) results.push(await summarize(lap, workById.get(lap.id)!));
    return results;
  } finally {
    // The single-lap decode fallback caches telemetry, and main-thread invalidations never reach this worker.
    for (const lapId of workById.keys()) cacheDelete(lapId);
  }
}

port.on("message", async (message: DriverLapWorkerMessage) => {
  if ("close" in message) {
    closeDb();
    port.close();
    return;
  }
  let reply: DriverLapWorkerReply;
  try {
    reply = { results: await processLaps(message) };
  } catch (error) {
    reply = { error: error instanceof Error ? error.message : String(error) };
  }
  port.postMessage(reply);
});
