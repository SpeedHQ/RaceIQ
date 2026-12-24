import { loadRacingLineBuildInput } from "@raceiq/backend-core/racing-line/build";
import { solveRacingLine } from "@raceiq/backend-core/racing-line/solve";
import type { RacingLineBuildJob } from "@raceiq/backend-core/racing-line/worker";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { SceneDecoder } from "./scene-engine/scene-decoder";

export const RACING_LINE_JOB = "racing-line";

/** Load the basis laps and solve their racing line on a decode worker, so neither the telemetry nor the solve touches the main thread. */
export const racingLineDecoder: SceneDecoder<RacingLineBuildJob, PersonalRacingLine> = {
  async decode({ gameId, trackId, routeId, lapIds, lapSetHash, basisScope }) {
    const prepared = await loadRacingLineBuildInput(gameId, trackId, lapIds, lapSetHash, basisScope, routeId);
    return "status" in prepared ? prepared : solveRacingLine(prepared);
  },
};
