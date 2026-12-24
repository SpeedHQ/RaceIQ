import { runCachedLapJob } from "../../worker-pool/result-cache";
import { computeCleanLapAggregate, selectEvidenceLaps, type CleanLapAggregate, type EvidenceOptions } from "./aggregate";
import { lapEvidenceJob } from "./job";

/** Select an experiment's clean laps and reduce them to an evidence bundle on the worker pool. */
export async function loadCleanLapAggregate(sessionId: number, opts?: EvidenceOptions): Promise<CleanLapAggregate> {
  const selection = await selectEvidenceLaps(sessionId, opts);
  const laps = selection.fallback ? [...selection.laps, selection.fallback] : selection.laps;
  if (laps.length === 0) return computeCleanLapAggregate(selection);
  const { aggregate } = await runCachedLapJob(lapEvidenceJob, selection, { lapIds: laps.map((lap) => lap.id), keep: ({ allDecoded }) => allDecoded });
  return aggregate;
}
