import { runCachedLapJob } from "../../worker-pool/result-cache";
import { computeCleanLapAggregate, selectEvidenceFrom, selectEvidenceLaps, type CleanLapAggregate, type EvidenceOptions, type EvidenceSelection } from "./aggregate";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { lapEvidenceJob } from "./job";

/** Select an experiment's clean laps and reduce them to an evidence bundle on the worker pool. */
export async function loadCleanLapAggregate(sessionId: number, opts?: EvidenceOptions): Promise<CleanLapAggregate> {
  return aggregateOf(await selectEvidenceLaps(sessionId, opts));
}

export const loadLapsAggregate = (pool: LapMeta[]): Promise<CleanLapAggregate> => aggregateOf(selectEvidenceFrom(pool));

async function aggregateOf(selection: EvidenceSelection): Promise<CleanLapAggregate> {
  const laps = selection.fallback ? [...selection.laps, selection.fallback] : selection.laps;
  if (laps.length === 0) return computeCleanLapAggregate(selection);
  const { aggregate } = await runCachedLapJob(lapEvidenceJob, selection, { lapIds: laps.map((lap) => lap.id), keep: ({ allDecoded }) => allDecoded });
  return aggregate;
}
