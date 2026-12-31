/**
 * Kunos shared-memory telemetry recorder.
 *
 * Records raw shared memory frames individually with type information
 * to a binary file for offline development and debugging.
 *
 * Format:
 *   Header: magic (8 bytes): "ACCTEST\0" for ACC, "ACEVTST\0" for AC Evo
 *           u32le version (4 bytes), counted separately per game
 *           u32le frameCount (4 bytes)
 *   Frames: [type(1 byte)] [size(4 bytes)] [data(N bytes)]
 *           type: 0=physics, 1=graphics, 2=static
 *
 * ACC version history:
 *   v2 — graphics buffer truncated at 1320 bytes (legacy ACC struct view).
 *        isValidLap and other tail fields not captured.
 *   v3 — graphics buffer captured at full 1588 bytes (ACC SDK v1.8.12).
 *        Includes sessionIndex, deltaLapTime, isValidLap, missingMandatoryPits, clock, etc.
 *
 * AC Evo version history:
 *   v1 — first version with its own magic. Earlier AC Evo dumps carry ACC's
 *        header (v2 or v3) and are recognised by their graphics page size.
 *
 * Reader must accept every version above. Frames are self-describing (length per frame),
 * so V2 bins parse fine — tail fields just return null on V2 buffers.
 */
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { timestampForFilename } from "@raceiq/game-sdk/session-capture/filename";
import { WorkerSessionRecorder } from "@raceiq/capture-formats/session/worker-recorder";
import { KUNOS_DUMP_FORMATS, type KunosDumpGameId } from "@raceiq/capture-formats/kunos/dump";
import { RAW_DUMP_EXTENSION } from "@raceiq/capture-formats/raw-dump";

// Header: magic(8) + version(4) + frameCount(4) = 16 bytes (same layout for every magic and version)
const HEADER_SIZE = 16;

function defaultRecordingDir(): string {
  return resolve(process.cwd(), "packages", "test-fixtures", "artifacts", "laps");
}

export class KunosRecorder {
  private readonly _gameId: KunosDumpGameId;
  private readonly _logTag: string;
  private _writer: WorkerSessionRecorder | null = null;
  private _path: string | null = null;
  private _frameCount = 0;
  private _lastStatic: Buffer | null = null;
  private _stopping: Promise<void> | null = null;

  constructor(gameId: KunosDumpGameId) {
    this._gameId = gameId;
    this._logTag = gameId === "acc" ? "[ACC Recorder]" : "[AC Evo Recorder]";
  }

  get recording(): boolean {
    return this._writer?.recording ?? false;
  }

  get frameCount(): number {
    return this._frameCount;
  }

  get path(): string | null {
    return this._path;
  }

  /** Start recording to a new file. Returns the file path. */
  start(dir?: string, prefix: string = this._gameId): string {
    if (this._writer) {
      void this.stop().catch((error) => {
        console.error(`${this._logTag} Failed to stop previous recording:`, error);
      });
    }

    const outDir = dir ?? defaultRecordingDir();
    const filename = `${prefix}-${timestampForFilename()}-${randomUUID()}${RAW_DUMP_EXTENSION}`;
    this._path = resolve(outDir, filename);
    this._writer = new WorkerSessionRecorder(this._gameId, {
      headerCountOffset: 12,
      patchCountOnClose: true,
      exclusiveFile: true,
      maxBatchBytes: 4 * 1024 * 1024,
    });
    this._writer.start(this._path);
    this._frameCount = 0;
    this._lastStatic = null;

    const header = Buffer.alloc(HEADER_SIZE);
    const { magic, version } = KUNOS_DUMP_FORMATS[this._gameId];
    magic.copy(header, 0);
    header.writeUInt32LE(version, 8);
    header.writeUInt32LE(0, 12);
    this._writer.writeRawCaptureBytes(header);

    console.log(`${this._logTag} Dump file queued: ${filename}`);
    return this._path;
  }

  /** Record physics buffer from shared memory */
  writePhysics(buffer: Buffer): void {
    this._writeBufferFrame(0, buffer);
  }

  /** Record graphics buffer from shared memory */
  writeGraphics(buffer: Buffer): void {
    this._writeBufferFrame(1, buffer);
  }

  /**
   * Record static buffer from shared memory.
   *
   * Deduplicated: only writes a frame when the bytes differ from the last
   * static frame written. The frame reader carries the last-seen static
   * forward when assembling triplets, so every state transition (e.g. the
   * game populating the track name mid-session) is still captured while
   * avoiding ~100Hz duplicate static frames.
   */
  writeStatic(buffer: Buffer): void {
    if (this._lastStatic?.equals(buffer)) return;
    if (this._writeBufferFrame(2, buffer)) this._lastStatic = Buffer.from(buffer);
  }

  /** Stop recording and flush to disk */
  async stop(): Promise<void> {
    if (!this._writer) return this._stopping ?? undefined;

    const writer = this._writer;
    const path = this._path!;
    const frameCount = this._frameCount;
    const fileSize = writer.getCurrentByteOffset();
    this._writer = null;
    this._lastStatic = null;

    const stopping = (async () => {
      await writer.stop();
      const fileSizeKb = (fileSize / 1024).toFixed(2);
      const filename = path.split(/[\\/]/).pop();
      console.log(`${this._logTag} Stopped. ${frameCount} frames (${fileSizeKb}KB) written to ${filename}`);
    })();
    this._stopping = stopping;
    try {
      await stopping;
    } finally {
      if (this._stopping === stopping) this._stopping = null;
    }
  }

  private _writeBufferFrame(type: number, buffer: Buffer): boolean {
    const writer = this._writer;
    if (!writer?.recording) {
      console.warn(`${this._logTag} recorder is inactive, cannot write`);
      return false;
    }

    const typeNames = ["physics", "graphics", "static"];
    const record = Buffer.allocUnsafe(5 + buffer.length);
    record.writeUInt8(type, 0);
    record.writeUInt32LE(buffer.length, 1);
    buffer.copy(record, 5);

    if (this._frameCount % 100 === 0) {
      console.log(`${this._logTag} Writing frame ${this._frameCount}: type=${typeNames[type]} size=${buffer.length}`);
    }

    writer.writeRawCaptureRecord(record);
    this._frameCount++;
    return true;
  }
}


export const accRecorder = new KunosRecorder("acc");
