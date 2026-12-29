import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import type { IRealtimeKunosMemoryReader } from "@raceiq/game-kunos/memory-reader";
import type { Triplet } from "@raceiq/game-kunos/triplet-pipeline";
import { ReplayedKunosMemoryReader } from "@raceiq/test-support/recordings/replayed-kunos-memory-reader";

export interface AccReplayPlan {
  /** Frames per second drop by this factor, so a whole lap replays in seconds. */
  stride: number;
  from?: number;
  to: number;
  /** Show frames by the clock, as the game does, instead of waiting until each one is read. */
  realtime?: boolean;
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

const GAME_FRAME_MS = 10;

/** Overwrites its pages like the running game, so a frame that nobody reads in time is lost. */
export class AccRealtimeReader implements IRealtimeKunosMemoryReader {
  readonly #frames: readonly Triplet[];
  readonly #exhausted = Promise.withResolvers<void>();
  readonly exhausted = this.#exhausted.promise;
  #startedAt: number | null = null;
  #latest: Triplet | null = null;

  constructor(frames: readonly Triplet[]) {
    this.#frames = frames;
  }

  start(): void {
    this.#startedAt = performance.now();
  }

  async stop(): Promise<void> {
    this.#startedAt = null;
  }

  getDebugBuffers(): Triplet | null {
    return this.#latest;
  }

  getLatestBuffers(): ReturnType<IRealtimeKunosMemoryReader["getLatestBuffers"]> {
    if (this.#startedAt === null) return { physics: null, graphics: null, staticData: null };
    const frame = this.#frames[Math.floor((performance.now() - this.#startedAt) / GAME_FRAME_MS)];
    if (!frame) {
      this.#exhausted.resolve();
      return { physics: null, graphics: null, staticData: null };
    }
    this.#latest = frame;
    return frame;
  }
}
