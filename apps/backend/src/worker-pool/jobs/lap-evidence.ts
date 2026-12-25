import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheDelete, cacheGet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { computeCleanLapAggregate, type EvidenceSelection } from "../../experiments/lap-evidence/aggregate";
import { lapEvidenceJob, type LapEvidenceResult } from "../../experiments/lap-evidence/job";

export const lapEvidenceWorkerJob: WorkerJob<EvidenceSelection, LapEvidenceResult> = {
  token: lapEvidenceJob,
  prepareLap: true,
  async run(selection) {
    const lapIds = new Set([...selection.laps, ...(selection.fallback ? [selection.fallback] : [])].map((lap) => lap.id));
    const uncached = [...lapIds].filter((lapId) => !cacheGet(lapId));
    let allDecoded = true;
    const loadLap: typeof getLapById = async (id, processing) => {
      const lap = await getLapById(id, processing);
      if (!lap || lap.parseError) allDecoded = false;
      return lap;
    };
    try {
      const aggregate = await computeCleanLapAggregate(selection, loadLap);
      return { aggregate, allDecoded };
    } finally {
      for (const lapId of uncached) cacheDelete(lapId);
    }
  },
};
