import type { RacingLineBuildJob } from "@raceiq/backend-core/racing-line/worker";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { RACING_LINE_JOB } from "./racing-line-decoder";
import { decodeOnPool } from "./scene-engine/decode-pool";

export function buildRacingLineOnPool(job: RacingLineBuildJob): Promise<PersonalRacingLine> {
  return decodeOnPool<RacingLineBuildJob, PersonalRacingLine>(RACING_LINE_JOB, job, "background");
}
