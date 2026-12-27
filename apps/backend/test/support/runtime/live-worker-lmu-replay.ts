import { readLMUFrames } from "@raceiq/capture-formats/lmu/dump";
import {
  LMU_GAME_VERSION_OFFSET, LMU_SCORING_INFO_OFFSET, LMU_SCORING_VEHICLES_OFFSET, LMU_SESSION_EVENT_OFFSET,
  LMU_SHARED_MEMORY_SIZE, LMU_TELEMETRY_HEADER_OFFSET, LMU_TELEMETRY_INFO_OFFSET,
} from "@raceiq/capture-formats/lmu/layout";
import { decodeLMUSourceFrame, type LMUSourceFrame } from "@raceiq/capture-formats/lmu/source-frame";
import type { LMUFrameReader } from "@raceiq/game-lmu/source";

export interface LmuReplayPlan {
  /** Shortest time between two frames. The game itself publishes every 10 ms. */
  paceMs: number;
  /** Bytes the frame queue may hold. */
  maxPendingBytes?: number;
}

const CAPTURE = "packages/test-fixtures/artifacts/sessions/lmu-spa-iron-lynx-gte.bin.gz";
/** Laps 7 and 8 and the start of lap 9. */
const LAP_SEVEN_START = 1_415;

export function readLmuRecording(): LMUSourceFrame[] {
  return readLMUFrames(CAPTURE).slice(LAP_SEVEN_START).map((frame, index) => {
    const decoded = decodeLMUSourceFrame(frame);
    if (!decoded?.playerScoring) throw new Error(`LMU replay frame ${index} has no player`);
    return decoded;
  });
}

/** Writes each recorded frame into one reused memory image, as the game does. */
export class ReplayedLmuMemoryReader implements LMUFrameReader {
  private readonly frames = readLmuRecording();
  private readonly memory = Buffer.alloc(LMU_SHARED_MEMORY_SIZE);
  private readonly end = Promise.withResolvers<void>();
  private readonly paceMs: number;
  private nextFrame = 0;
  private nextFrameAt = 0;
  readonly exhausted = this.end.promise;

  constructor({ paceMs }: LmuReplayPlan) {
    this.paceMs = paceMs;
  }

  start(): void {}
  async stop(): Promise<void> {}

  readLatest(): Buffer {
    const now = performance.now();
    const frame = this.frames[this.nextFrame];
    if (frame && now >= this.nextFrameAt) {
      this.publish(frame);
      this.nextFrame++;
      this.nextFrameAt = now + this.paceMs;
      if (this.nextFrame === this.frames.length) this.end.resolve();
    }
    return this.memory;
  }

  private publish({ gameVersion, sessionEvent, telemetry, scoringInfo, playerScoring }: LMUSourceFrame): void {
    this.memory.writeInt32LE(gameVersion, LMU_GAME_VERSION_OFFSET);
    this.memory.writeUInt32LE(sessionEvent, LMU_SESSION_EVENT_OFFSET);
    scoringInfo.copy(this.memory, LMU_SCORING_INFO_OFFSET);
    playerScoring!.copy(this.memory, LMU_SCORING_VEHICLES_OFFSET);
    const [vehicleCount, playerSlot, playerHasVehicle] = [1, 0, 1];
    this.memory.set([vehicleCount, playerSlot, playerHasVehicle], LMU_TELEMETRY_HEADER_OFFSET);
    telemetry.copy(this.memory, LMU_TELEMETRY_INFO_OFFSET);
  }
}
