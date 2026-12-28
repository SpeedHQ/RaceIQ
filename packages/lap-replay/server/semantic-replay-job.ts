import { runWorkerJob } from "@raceiq/worker-pool/client";
import { semanticReplayToken, type SemanticReplayInput, type SemanticReplayResult } from "./lap-job-tokens";

export function replaySemanticOnPool(input: SemanticReplayInput): Promise<SemanticReplayResult> {
  return runWorkerJob(semanticReplayToken, input);
}
