import { loadRacingLineBuildInput } from "@raceiq/backend-core/racing-line/build";
import { solveRacingLine } from "@raceiq/backend-core/racing-line/solve";
import type { RacingLineBuildJob } from "@raceiq/backend-core/racing-line/worker";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { racingLineToken } from "./lap-job-tokens";

/** Load the basis laps and solve their racing line on a pool worker, so neither the telemetry nor the solve touches the main thread. */
export const racingLineJob: WorkerJob<RacingLineBuildJob, PersonalRacingLine> = {
  token: racingLineToken,
  prepareLap: true,
  async run({ gameId, trackId, routeId, lapIds, lapSetHash, basisScope }) {
    const prepared = await loadRacingLineBuildInput(gameId, trackId, lapIds, lapSetHash, basisScope, routeId);
    return "status" in prepared ? prepared : solveRacingLine(prepared);
  },
};
