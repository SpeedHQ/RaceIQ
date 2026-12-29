import { Worker, type WorkerOptions } from "node:worker_threads";
import { onLapCacheInvalidated } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { logger } from "@raceiq/backend-core/runtime/logger";
import { isSessionActive } from "@raceiq/backend-core/session-capture/session-activity";
import { IS_COMPILED } from "@raceiq/runtime-config/paths";
import { trackSegmentsRevision } from "@raceiq/shared/racing/tracks/storage/meta";
import { workerPoolSize } from "@raceiq/worker-pool/config";
import { createWorkerPool, type WorkerPool, type WorkerPoolOptions } from "@raceiq/worker-pool/pool";

function createBackendWorker(): Worker {
  const options: WorkerOptions & Bun.WorkerOptions = { smol: true };
  return new Worker(IS_COMPILED ? "./apps/backend/src/worker-pool/entry.ts" : new URL("./entry.ts", import.meta.url), options);
}

function warnInvalidSize(override: string): void {
  logger.warn({ override }, "Invalid RACEIQ_WORKER_POOL_SIZE; expected an integer from 1 to 8");
}

export function createBackendWorkerPool(options: Partial<WorkerPoolOptions> = {}): WorkerPool {
  return createWorkerPool({
    size: workerPoolSize(process.env.RACEIQ_WORKER_POOL_SIZE, warnInvalidSize),
    isRecording: isSessionActive,
    segmentsRevision: trackSegmentsRevision,
    subscribeLapInvalidation: onLapCacheInvalidated,
    createWorker: createBackendWorker,
    ...options,
  });
}
