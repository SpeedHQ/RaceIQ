import type { GameId } from "@raceiq/shared/games/ids";
import { defineWorkerJob } from "@raceiq/worker-pool/job";

export interface LapSlicingInput {
  readonly path: string;
  /** Where the job writes the sliced file; the caller publishes or removes it. */
  readonly tempPath: string;
  readonly byteLength: number;
  readonly gameId: GameId;
  readonly frameByteOffset: number;
  readonly frameCount: number;
}

export interface LapSlicingResult {
  /** True when `tempPath` holds a verified file that should replace `path`. */
  readonly replacesFile: boolean;
  /** Encoded slice index, or null when the lap must keep loading whole. */
  readonly index: Uint8Array | null;
  readonly failure: string | null;
}

export const lapSlicingJob = defineWorkerJob<LapSlicingInput, LapSlicingResult>("slice-lap-recording", "lap-slicing");
