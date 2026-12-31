import type { GameId } from "@raceiq/shared/games/ids";
import { defineWorkerJob } from "@raceiq/worker-pool/job";
import type { CornerFrameColumns } from "./frames";

export interface CornerSessionRequest {
  gameId: GameId;
  trackId: string;
  lapIds: readonly number[];
}

/** Null when none of the laps has usable telemetry. */
export const cornerSessionJob = defineWorkerJob<CornerSessionRequest, CornerFrameColumns | null>("driver-corner-session", "driver-profile");
