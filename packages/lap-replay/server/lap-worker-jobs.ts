import type { AnyWorkerJob } from "@raceiq/worker-pool/job";
import { alignedLapSetJob } from "./aligned-lap-set-decoder";
import { markerLapJob } from "./marker-lap-decoder";
import { racingLineJob } from "./racing-line-decoder";
import { replayPartJob, replayPartsJob } from "./replay-part-decoder";
import { replayWindowJob } from "./replay-window-decoder";
import { replaySummaryJob, semanticReplayJob } from "./semantic-replay-decoder";

export const lapWorkerJobs: readonly AnyWorkerJob[] = [alignedLapSetJob, semanticReplayJob, replayPartsJob, replayPartJob, replaySummaryJob, racingLineJob, markerLapJob, replayWindowJob];
