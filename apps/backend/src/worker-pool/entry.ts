import { parentPort } from "node:worker_threads";
import { hydrateDiscoveredAcEvoCars, hydrateDiscoveredAcEvoTracks } from "@raceiq/backend-core/db/ac-evo-discovery";
import { cacheDelete } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { closeDb, readClient } from "@raceiq/db";
import { listDiscoveredCars } from "@raceiq/db/discovered-cars";
import { listDiscoveredTracks } from "@raceiq/db/discovered-tracks";
import { injectDiscoveredAMS2Identity } from "@raceiq/game-ams2-metadata/index";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { injectDiscoveredIRacingIdentity } from "@raceiq/game-iracing-metadata/index";
import { injectDiscoveredLMUIdentity } from "@raceiq/game-lmu-metadata/index";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { serveWorkerJobs } from "@raceiq/worker-pool/serve";
import { initServerGameAdapters } from "../games/init";
import { initMotecTargets } from "../games/motec-init";
import { workerJobs } from "./jobs";

initGameAdapters(featureFlags().gt7);
initServerGameAdapters(featureFlags().gt7);
initMotecTargets();

async function configureReadConnection(): Promise<void> {
  await readClient.execute("PRAGMA busy_timeout = 5000");
  await readClient.execute("PRAGMA foreign_keys = ON");
  await readClient.execute("PRAGMA query_only = ON");
}

/** The main thread can discover cars and tracks while this worker is alive. */
async function hydrateDiscoveredIdentities(): Promise<void> {
  await hydrateDiscoveredAcEvoCars();
  await hydrateDiscoveredAcEvoTracks();
  injectDiscoveredIRacingIdentity(await listDiscoveredCars("iracing"), await listDiscoveredTracks("iracing"));
  injectDiscoveredLMUIdentity(await listDiscoveredCars("lmu"), await listDiscoveredTracks("lmu"));
  injectDiscoveredAMS2Identity(await listDiscoveredCars("ams2"), await listDiscoveredTracks("ams2"));
}

serveWorkerJobs({
  port: parentPort!,
  jobs: workerJobs,
  ready: configureReadConnection(),
  prepareLap: hydrateDiscoveredIdentities,
  invalidateLap: cacheDelete,
  close: closeDb,
});
