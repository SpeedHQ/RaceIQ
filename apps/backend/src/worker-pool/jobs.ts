import { lapWorkerJobs } from "@raceiq/lap-replay/server/lap-worker-jobs";
import { sceneWorkerJobs } from "@raceiq/lap-replay/server/scene-worker-jobs";
import type { AnyWorkerJob } from "@raceiq/worker-pool/job";
import { cornerCoachingJob } from "../ai/corner-coaching-analysis";
import { driverLapsWorkerJob } from "../driver-profile/lap-job-worker";
import { engineerAllTimeBestWorkerJob, engineerDynamicsWorkerJob, engineerTraceWorkerJob } from "./jobs/engineer-lap";
import { lapEvidenceWorkerJob } from "./jobs/lap-evidence";
import { reviewLineSpreadWorkerJob } from "./jobs/line-spread";

/** Every job a pool worker can run. */
export const workerJobs: readonly AnyWorkerJob[] = [
  ...sceneWorkerJobs,
  ...lapWorkerJobs,
  driverLapsWorkerJob,
  reviewLineSpreadWorkerJob,
  lapEvidenceWorkerJob,
  cornerCoachingJob,
  engineerTraceWorkerJob,
  engineerDynamicsWorkerJob,
  engineerAllTimeBestWorkerJob,
];
