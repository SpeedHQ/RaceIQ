import {
  LMU_MAPPING_NAME,
  LMU_SCORING_INFO,
  LMU_SCORING_INFO_OFFSET,
  LMU_TELEMETRY,
  LMU_TELEMETRY_INFO_OFFSET,
} from "@raceiq/capture-formats/lmu/layout";
import { RawSectionTap } from "@raceiq/game-sdk/session-capture/raw-section-tap";
import { LMUSharedMemoryReader, lmuSnapshotsCoherent } from "./memory-reader";
import { lmuRecorder, type LMURecorderContract } from "./recorder";
import type { LMUFrameReader } from "./source";

/** Raw copies queued behind a slow disk; past this, copies are skipped instead of growing memory. */
const MAX_PENDING_RAW_WRITES = 64;

/**
 * Dump mode only: delegates to the unchanged production reader and, per poll, also writes the whole
 * LMU_Data mapping to the dump for later reprocessing. The delegate's result is returned untouched.
 */
export class LMUDumpFrameReader implements LMUFrameReader {
  private readonly inner: LMUFrameReader;
  private readonly tap: Pick<RawSectionTap, "connect" | "copy" | "close">;
  private readonly recorder: LMURecorderContract;
  private chain: Promise<void> = Promise.resolve();
  private pending = 0;
  private lastTelemetryElapsed = Number.NaN;
  private lastScoringElapsed = Number.NaN;
  private lastErrorLogAt = 0;

  constructor(inner: LMUFrameReader, tap: Pick<RawSectionTap, "connect" | "copy" | "close">, recorder: LMURecorderContract) {
    this.inner = inner;
    this.tap = tap;
    this.recorder = recorder;
  }

  start(): void { this.inner.start(); }

  readLatest(): Buffer | null {
    const result = this.inner.readLatest();
    const write = this.recorder.writeRawMemory;
    // A null result means the production reader saw no coherent snapshot; nothing trustworthy to record.
    if (!result || !write || !this.recorder.recording || !this.tap.connect() || this.pending >= MAX_PENDING_RAW_WRITES) return result;
    // Record only when the game advanced; polling at 10 ms would otherwise copy ~320 KB of mostly unchanged memory.
    const telemetryElapsed = result.readDoubleLE(LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.elapsedTime);
    const scoringElapsed = result.readDoubleLE(LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.currentElapsedTime);
    if (telemetryElapsed === this.lastTelemetryElapsed && scoringElapsed === this.lastScoringElapsed) return result;
    const wallMs = Date.now();
    const monotonicMs = performance.now();
    const memory = this.tap.copy();
    // LMU writes while we read: keep the copy only when it matches the coherent snapshot just consumed.
    if (!memory || !lmuSnapshotsCoherent(result, memory)) return result;
    this.lastTelemetryElapsed = telemetryElapsed;
    this.lastScoringElapsed = scoringElapsed;
    this.pending++;
    this.chain = this.chain
      .then(() => write.call(this.recorder, memory, wallMs, monotonicMs))
      .catch((error: unknown) => this.logFailure(error))
      .finally(() => { this.pending--; });
    return result;
  }

  async stop(): Promise<void> {
    // Raw writes must land before the source stops the recorder.
    await this.chain;
    this.tap.close();
    await this.inner.stop();
  }

  private logFailure(error: unknown): void {
    const now = Date.now();
    if (now - this.lastErrorLogAt < 5000) return;
    this.lastErrorLogAt = now;
    console.error("[LMU] Raw dump write failed:", error instanceof Error ? error.message : error);
  }
}

/** The production shared-memory reader wrapped for dump mode; recording goes through the shared recorder. */
export function createLMUDumpReader(): LMUFrameReader {
  return new LMUDumpFrameReader(new LMUSharedMemoryReader(), new RawSectionTap(LMU_MAPPING_NAME), lmuRecorder);
}
