import { cacheDelete, cacheGet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { computeCleanLapAggregate, type CleanLapAggregate, type EvidenceSelection } from "../../experiments/lap-evidence/aggregate";
import { lapEvidenceJob } from "../../experiments/lap-evidence/job";

export const lapEvidenceWorkerJob: WorkerJob<EvidenceSelection, CleanLapAggregate> = {
  token: lapEvidenceJob,
  prepareLap: true,
  async run(selection) {
    const lapIds = new Set([...selection.laps, ...(selection.fallback ? [selection.fallback] : [])].map((lap) => lap.id));
    const uncached = [...lapIds].filter((lapId) => !cacheGet(lapId));
    try {
      return await computeCleanLapAggregate(selection);
    } finally {
      for (const lapId of uncached) cacheDelete(lapId);
    }
  },
};
