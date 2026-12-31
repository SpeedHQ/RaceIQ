import { lapWorkerJobs } from "@raceiq/lap-replay/server/lap-worker-jobs";
import { sceneWorkerJobs } from "@raceiq/lap-replay/server/scene-worker-jobs";
import { lapSlicingWorkerJob } from "@raceiq/backend-core/session-capture/lap-slice-builder";
import type { AnyWorkerJob } from "@raceiq/worker-pool/job";
import { cornerCoachingJob } from "../ai/corner-coaching-analysis";
import { lapCausesJob } from "../ai/lap-causes-analysis";
import { cornerPassJob } from "@raceiq/assistant/ai/corner-passes";
import { cornerSessionWorkerJob } from "../driver-profile/corners/session-job-worker";
import { driverLapsWorkerJob } from "../driver-profile/lap-job-worker";
import { engineerAllTimeBestWorkerJob, engineerDynamicsWorkerJob, engineerTraceWorkerJob } from "./jobs/engineer-lap";
import { lapEvidenceWorkerJob } from "./jobs/lap-evidence";
import { reviewLineSpreadWorkerJob } from "./jobs/line-spread";

/** Every job a pool worker can run. */
export const workerJobs: readonly AnyWorkerJob[] = [
  ...sceneWorkerJobs,
  ...lapWorkerJobs,
  driverLapsWorkerJob,
  cornerSessionWorkerJob,
  reviewLineSpreadWorkerJob,
  lapEvidenceWorkerJob,
  cornerCoachingJob,
  lapCausesJob,
  cornerPassJob,
  lapSlicingWorkerJob,
  engineerTraceWorkerJob,
  engineerDynamicsWorkerJob,
  engineerAllTimeBestWorkerJob,
];
