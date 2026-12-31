import type { Worker } from "node:worker_threads";
import { Semaphore } from "effect";
import { runWorkerJob } from "@raceiq/worker-pool/client";
import { createCornerBuilds, type CornerSessionRunner } from "./build";
import { createCornerAnalytics } from "./duckdb-client";
import { createCornerQuery } from "./load";
import { cornerSessionJob } from "./session-job";

const pooledSessions: CornerSessionRunner = (request, signal) => runWorkerJob(cornerSessionJob, request, { signal, units: request.lapIds.length });

interface DriverCornerOptions {
  createWorker?: () => Worker;
  runSession?: CornerSessionRunner;
}

/** The rebuildable corner store: one build service, one query service and the DuckDB worker they share. */
export function createDriverCorners({ createWorker, runSession = pooledSessions }: DriverCornerOptions = {}) {
  const analytics = createCornerAnalytics(createWorker);
  const files = Semaphore.makeUnsafe(1);
  const builds = createCornerBuilds({ analytics, files, runSession });
  return {
    status: builds.status,
    start: builds.start,
    analyse: createCornerQuery(analytics, files),
    async stop(): Promise<void> {
      await builds.stop();
      await analytics.close();
    },
  };
}

type DriverCorners = ReturnType<typeof createDriverCorners>;

let installed: DriverCorners | null = null;

export function driverCorners(): DriverCorners {
  return installed ??= createDriverCorners();
}

/** Test seam: replaces the instance the routes use. `null` restores a fresh default. */
export function installDriverCorners(corners: DriverCorners | null): void {
  installed = corners;
}
