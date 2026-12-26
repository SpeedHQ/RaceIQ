import { parentPort } from "node:worker_threads";
import { cacheDelete } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { closeDb } from "@raceiq/db";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { serveWorkerJobs } from "@raceiq/worker-pool/serve";
import { initServerGameAdapters } from "../../../src/games/init";
import { lapRangeTestJobs } from "./lap-range-jobs";

initGameAdapters();
initServerGameAdapters();
serveWorkerJobs({
  port: parentPort!,
  jobs: lapRangeTestJobs,
  ready: Promise.resolve(),
  prepareLap: () => Promise.resolve(),
  invalidateLap: cacheDelete,
  close: closeDb,
});
