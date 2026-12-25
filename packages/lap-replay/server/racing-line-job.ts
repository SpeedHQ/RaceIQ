import type { RacingLineBuildJob } from "@raceiq/backend-core/racing-line/worker";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { runWorkerJob } from "@raceiq/worker-pool/client";
import { racingLineToken } from "./lap-job-tokens";

export function buildRacingLineOnPool(job: RacingLineBuildJob): Promise<PersonalRacingLine> {
  return runWorkerJob(racingLineToken, job);
}
