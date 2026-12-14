import { ALIGNED_LAP_SET_JOB, type AlignedLapSetInput, type AlignedLapSetResult } from "./aligned-lap-set-decoder";
import { decodeOnPool } from "./scene-engine/decode-pool";

export function alignLapSetOnPool(input: AlignedLapSetInput): Promise<AlignedLapSetResult> {
  return decodeOnPool<AlignedLapSetInput, AlignedLapSetResult>(ALIGNED_LAP_SET_JOB, input);
}
