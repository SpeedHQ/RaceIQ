import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import type { Triplet } from "@raceiq/game-kunos/triplet-pipeline";
import { ReplayedKunosMemoryReader } from "@raceiq/test-support/recordings/replayed-kunos-memory-reader";

export interface AccReplayPlan {
  /** Frames per second drop by this factor, so a whole lap replays in seconds. */
  stride: number;
  from?: number;
  to: number;
}

const CAPTURE = "packages/test-fixtures/artifacts/sessions/acc-2026-04-10T02-59-28-972Z.bin.gz";

export function accReplayFrames({ stride, from = 0, to }: AccReplayPlan): Triplet[] {
  return readKunosFrames("acc", CAPTURE, to).filter((_, index) => index >= from && index % stride === 0);
}

/** Delivers each frame once. A repeated last frame would make the recorded length depend on stop timing. */
export class AccReplayReader extends ReplayedKunosMemoryReader {
  #unread: number;

  constructor(frames: readonly Triplet[]) {
    super(frames);
    this.#unread = frames.length;
  }

  override getLatestBuffers(): ReturnType<ReplayedKunosMemoryReader["getLatestBuffers"]> {
    if (this.#unread === 0) return { physics: null, graphics: null, staticData: null };
    const buffers = super.getLatestBuffers();
    if (buffers.physics) this.#unread--;
    return buffers;
  }
}
