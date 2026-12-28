import { parentPort } from "node:worker_threads";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { registerGame } from "@raceiq/shared/games/registry";
import { cacheDelete } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { serveWorkerJobs } from "@raceiq/worker-pool/serve";
import { sceneWorkerJobs } from "../../server/scene-worker-jobs";
import { testServerAdapters } from "./server-games";

initGameAdapters();
for (const adapter of testServerAdapters) {
  registerServerGame(adapter);
  registerGame(adapter);
}

serveWorkerJobs({
  port: parentPort!,
  jobs: sceneWorkerJobs,
  ready: Promise.resolve(),
  prepareLap: () => Promise.resolve(),
  invalidateLap: cacheDelete,
  close: () => parentPort!.close(),
});
