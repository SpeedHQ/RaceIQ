import { cacheDelete, cacheGet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { computeReviewLineSpread, reviewLineSpreadJob, type ReviewLineSpreadInput, type ReviewLineSpreadResult } from "@raceiq/session-analyse/server/line-spread";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { resolveLapCorners } from "../../tracks/corner-resolution";

export const reviewLineSpreadWorkerJob: WorkerJob<ReviewLineSpreadInput, ReviewLineSpreadResult> = {
  token: reviewLineSpreadJob,
  prepareLap: true,
  async run(input) {
    const uncached = input.lapIds.filter((lapId) => !cacheGet(lapId));
    try {
      return await computeReviewLineSpread(input, resolveLapCorners);
    } finally {
      // The single-lap decode fallback caches telemetry even with `cacheTelemetry: false`.
      for (const lapId of uncached) cacheDelete(lapId);
    }
  },
};
