import { parentPort } from "node:worker_threads";
import { cacheDelete } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { closeDb } from "@raceiq/db";
import { serveWorkerJobs } from "@raceiq/worker-pool/serve";
import { testJobs } from "./test-jobs";

serveWorkerJobs({
  port: parentPort!,
  jobs: testJobs,
  ready: Promise.resolve(),
  prepareLap: () => Promise.resolve(),
  invalidateLap: cacheDelete,
  close: closeDb,
});
