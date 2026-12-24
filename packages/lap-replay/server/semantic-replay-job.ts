import { SEMANTIC_REPLAY_JOB, type SemanticReplayInput, type SemanticReplayResult } from "./semantic-replay-decoder";
import { decodeOnPool } from "./scene-engine/decode-pool";

export function replaySemanticOnPool(input: SemanticReplayInput): Promise<SemanticReplayResult> {
  return decodeOnPool<SemanticReplayInput, SemanticReplayResult>(SEMANTIC_REPLAY_JOB, input);
}
