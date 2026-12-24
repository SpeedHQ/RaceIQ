import { defineWorkerJob } from "@raceiq/worker-pool/job";
import type { CleanLapAggregate, EvidenceSelection } from "./aggregate";

export const lapEvidenceJob = defineWorkerJob<EvidenceSelection, CleanLapAggregate>("lap-evidence", "lap-evidence");
