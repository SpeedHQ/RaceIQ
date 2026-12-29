import { defineWorkerJob } from "@raceiq/worker-pool/job";
import type { CleanLapAggregate, EvidenceSelection } from "./aggregate";

export interface LapEvidenceResult {
  aggregate: CleanLapAggregate;
  /** False when a lap was missing or its telemetry could not be read. */
  allDecoded: boolean;
}

export const lapEvidenceJob = defineWorkerJob<EvidenceSelection, LapEvidenceResult>("lap-evidence", "lap-evidence");
