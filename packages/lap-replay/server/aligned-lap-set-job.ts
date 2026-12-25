import { runWorkerJob } from "@raceiq/worker-pool/client";
import { alignedLapSetToken, type AlignedLapSetInput, type AlignedLapSetResult } from "./lap-job-tokens";

export function alignLapSetOnPool(input: AlignedLapSetInput): Promise<AlignedLapSetResult> {
  return runWorkerJob(alignedLapSetToken, input);
}
