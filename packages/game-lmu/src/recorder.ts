import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import {
  LMU_DUMP_FRAME_HEADER_SIZE as FRAME_HEADER_SIZE,
  LMU_DUMP_HEADER_SIZE as HEADER_SIZE,
  LMU_DUMP_MAGIC,
  LMU_DUMP_SOURCE_FRAME_TYPE as SOURCE_FRAME_TYPE,
  LMU_DUMP_RAW_MEMORY_HEADER_SIZE,
  LMU_DUMP_RAW_MEMORY_NEW,
  LMU_DUMP_RAW_MEMORY_SAME,
  LMU_DUMP_RAW_MEMORY_TYPE,
  LMU_DUMP_VERSION,
} from "@raceiq/capture-formats/lmu/dump-decoder";

import { LMU_MAX_SOURCE_FRAME_SIZE } from "@raceiq/capture-formats/lmu/source-frame";
import { RAW_DUMP_EXTENSION } from "@raceiq/capture-formats/raw-dump";
import { WorkerSessionRecorder } from "@raceiq/capture-formats/session/worker-recorder";

function defaultRecordingDir(): string {
  return resolve(process.cwd(), "packages", "test-fixtures", "artifacts", "laps");
}

export interface LMURecorderContract {
  readonly recording: boolean;
  start(directory?: string): string;
  writeFrame(frame: Buffer): void | Promise<void>;
  /** Dump mode only: the whole raw LMU_Data mapping as read from the game. */
  writeRawMemory?(memory: Buffer, wallMs: number, monotonicMs: number): Promise<void>;
  stop(): Promise<void>;
}

export class LMURecorder implements LMURecorderContract {
  private writer: WorkerSessionRecorder | null = null;
  private recordingPath: string | null = null;
  private writtenFrameCount = 0;
  private stopPromise: Promise<void> | null = null;
  private lastRawMemory: Buffer | null = null;

  get recording(): boolean {
    return this.writer?.recording ?? false;
  }

  get frameCount(): number {
    return this.writtenFrameCount;
  }

  get path(): string | null {
    return this.recordingPath;
  }

  start(directory?: string): string {
    if (this.writer?.recording && this.recordingPath) return this.recordingPath;
    if (this.stopPromise) throw new Error("Cannot start LMU recorder while prior capture is flushing");

    const outputDirectory = directory ?? defaultRecordingDir();
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    this.recordingPath = resolve(outputDirectory, `lmu-${timestamp}-${randomUUID()}${RAW_DUMP_EXTENSION}`);
    this.writer = new WorkerSessionRecorder("lmu", {
      headerCountOffset: 12,
      patchCountOnClose: true,
      exclusiveFile: true,
      maxBatchBytes: 4 * 1024 * 1024,
    });
    this.writer.start(this.recordingPath);
    this.writtenFrameCount = 0;
    this.lastRawMemory = null;

    const header = Buffer.alloc(HEADER_SIZE);
    LMU_DUMP_MAGIC.copy(header, 0);
    header.writeUInt32LE(LMU_DUMP_VERSION, 8);
    this.writer.writeRawCaptureBytes(header);
    return this.recordingPath;
  }

  async writeFrame(frame: Buffer): Promise<void> {
    if (!this.writer) return;
    if (this.writer.error) throw this.writer.error;
    if (frame.length === 0 || frame.length > LMU_MAX_SOURCE_FRAME_SIZE) {
      throw new Error(`LMU dump frame is invalid (${frame.length} bytes)`);
    }
    const record = Buffer.allocUnsafe(FRAME_HEADER_SIZE + frame.length);
    record.writeUInt8(SOURCE_FRAME_TYPE, 0);
    record.writeUInt32LE(frame.length, 1);
    frame.copy(record, FRAME_HEADER_SIZE);
    await this.writer.writeRawCaptureRecordAsync(record);
    this.writtenFrameCount++;
  }

  async writeRawMemory(memory: Buffer, wallMs: number, monotonicMs: number): Promise<void> {
    if (!this.writer) return;
    if (this.writer.error) throw this.writer.error;
    // Identical consecutive copies keep only their timing; readers repeat the previous bytes.
    const same = this.lastRawMemory !== null && this.lastRawMemory.equals(memory);
    const bodySize = same ? 0 : memory.length;
    const record = Buffer.allocUnsafe(FRAME_HEADER_SIZE + LMU_DUMP_RAW_MEMORY_HEADER_SIZE + bodySize);
    record.writeUInt8(LMU_DUMP_RAW_MEMORY_TYPE, 0);
    record.writeUInt32LE(LMU_DUMP_RAW_MEMORY_HEADER_SIZE + bodySize, 1);
    record.writeDoubleLE(wallMs, FRAME_HEADER_SIZE);
    record.writeDoubleLE(monotonicMs, FRAME_HEADER_SIZE + 8);
    record.writeUInt8(same ? LMU_DUMP_RAW_MEMORY_SAME : LMU_DUMP_RAW_MEMORY_NEW, FRAME_HEADER_SIZE + 16);
    if (!same) {
      memory.copy(record, FRAME_HEADER_SIZE + LMU_DUMP_RAW_MEMORY_HEADER_SIZE);
      this.lastRawMemory = memory;
    }
    await this.writer.writeRawCaptureRecordAsync(record);
  }

  async stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    if (!this.writer) return;

    const writer = this.writer;
    this.writer = null;
    this.stopPromise = (async () => {
      await writer.stop();
      console.log(`[LMU Recorder] Saved ${this.writtenFrameCount} frames to ${this.recordingPath}`);
    })();
    try {
      await this.stopPromise;
    } finally {
      this.stopPromise = null;
    }
  }
}

export const lmuRecorder = new LMURecorder();
