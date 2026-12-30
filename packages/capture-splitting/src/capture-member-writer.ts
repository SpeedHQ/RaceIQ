import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { Schema } from "effect";
import {
  encodeMetaFrame, encodeParserBootstrapFrame, encodeSegmentBoundaryFrame, encodeSegmentContextEndFrame,
  encodeSegmentContextFrame, encodeSessionClockAnchor, encodeSparseCaptureFormatFrame, type SessionCaptureRecord,
} from "@raceiq/capture-formats/session/framing";
import { SparseCaptureEncoder } from "@raceiq/capture-formats/session/sparse-recorder";
import { ChunkSchema, type Chunk, type GameId, type LapWindow } from "./contract";
import { SplitFailure } from "./split-failure";
import { encodeStreamingFrame } from "./streaming";

const MAX_AUXILIARY_MEMBER_BYTES = 64 * 1024 * 1024;

type FrameRecord = Extract<SessionCaptureRecord, { kind: "frame" }>;
type ContextMarker = Extract<SessionCaptureRecord, { kind: "segment-context" | "segment-context-end" }>;

type SourceNote = Extract<SessionCaptureRecord, { bytes: Buffer }>;
type HeldBackRecord = ContextMarker | SourceNote;

export const isContextMarker = (record: SessionCaptureRecord): record is ContextMarker =>
  record.kind === "segment-context" || record.kind === "segment-context-end";

/** Records copied byte for byte: game data that arrived between frames, such as ACC broadcast messages. */
export const isSourceNote = (record: SessionCaptureRecord): record is SourceNote => "bytes" in record;

/** Records that may sit between a lap's last frame and its completion frame. */
export const isHeldBack = (record: SessionCaptureRecord): record is HeldBackRecord => isContextMarker(record) || isSourceNote(record);

const markerBytes = (record: Exclude<SessionCaptureRecord, FrameRecord>): Buffer => {
  if (isSourceNote(record)) return record.bytes;
  switch (record.kind) {
    case "clock-anchor": return encodeSessionClockAnchor(record.frameTimeMs, record.utcTimeMs);
    case "segment-boundary": return encodeSegmentBoundaryFrame();
    case "segment-context": return encodeSegmentContextFrame();
    case "segment-context-end": return encodeSegmentContextEndFrame();
    case "parser-bootstrap": return encodeParserBootstrapFrame(record.gameId, record.payload);
  }
};

const writeFailure = (error: unknown) =>
  new SplitFailure("IO", error instanceof Error ? error.message : String(error), { cause: error });

const lapProvenance = (lap: LapWindow, ordinal: number, sourceRevision: string): Partial<Chunk> => ({
  ...(lap.lapGuid === undefined ? {} : { lapGuid: lap.lapGuid }),
  ...(lap.originalActivityId === undefined ? {} : { originalActivityId: lap.originalActivityId }),
  ...(lap.originalSourceRevision === undefined ? {} : { originalSourceRevision: lap.originalSourceRevision }),
  ...(lap.driverAttribution === undefined ? {} : { driverAttribution: lap.driverAttribution }),
  ...(lap.driverAttributionStints === undefined ? {} : { driverAttributionStints: lap.driverAttributionStints }),
  ...(lap.sourceClockDomain === undefined ? {} : { sourceClockDomain: lap.sourceClockDomain }),
  ...(lap.sourceLapStartMs === undefined ? {} : { sourceLapStartMs: lap.sourceLapStartMs }),
  ...(lap.sourceLapEndMs === undefined ? {} : { sourceLapEndMs: lap.sourceLapEndMs }),
  sourceCoverageStart: ordinal,
  sourceCoverageEnd: ordinal + lap.frameCount,
  sourceCoverageComplete: lap.sourceCoverageComplete ?? true,
  sourceRevision: lap.sourceRevision ?? sourceRevision,
});

const emptyChunk = (index: number, lap: LapWindow | null, sourceRevision: string, ordinal: number, offset: number, timestamp: number | undefined): Chunk => {
  const name = `${String(index).padStart(6, "0")}-${lap ? `lap-${lap.lapNumber}` : "aux"}.bin`;
  return {
    id: name,
    kind: lap ? "lap" : "auxiliary",
    ...(lap ? {
      lapId: lap.lapId, lapNumber: lap.lapNumber, ownedFrameCount: lap.frameCount, trailingContextFrameCount: 0,
      ...lapProvenance(lap, ordinal, sourceRevision),
      ...(lap.parserCheckpoint ? { parserBootstrapHash: createHash("sha256").update(lap.parserCheckpoint).digest("hex") } : {}),
    } : {}),
    path: name, byteLength: 0, firstOrdinal: ordinal, recordCount: 0, sourceStart: ordinal,
    sourceEnd: ordinal, sourceByteStart: offset, sourceByteEnd: offset,
    ...(timestamp === undefined ? {} : { firstTimestamp: timestamp }),
  };
};

/** Writes source records into one file per lap or auxiliary range and describes each file as a chunk. */
export class CaptureMemberWriter {
  readonly chunks: Chunk[] = [];
  recordCount = 0;
  frameCount = 0;
  outputBytes = 0;
  completedLaps = 0;
  private readonly outputDirectory: string;
  private readonly gameId: GameId;
  private readonly sourceRevision: string;
  private readonly signal: AbortSignal;
  private readonly encoder: SparseCaptureEncoder;
  private readonly lapChunkIndex = new Map<string, number>();
  private readonly heldBackRecords: HeldBackRecord[] = [];
  private readonly pendingWrites: Buffer[] = [];
  private pendingWriteBytes = 0;
  private handle: FileHandle | null = null;
  private activeKey: string | null = null;
  private activeChunkIndex = -1;
  private activeRecords = 0;
  private activeLength = 0;
  private activeLastTimestamp: number | undefined = undefined;
  private sourceByteEnd = 0;

  constructor(outputDirectory: string, gameId: GameId, sourceRevision: string, signal: AbortSignal) {
    this.outputDirectory = outputDirectory;
    this.gameId = gameId;
    this.sourceRevision = sourceRevision;
    this.signal = signal;
    this.encoder = new SparseCaptureEncoder(gameId);
  }

  /** Continue the file for this owner, or finish the current file and start the next one. */
  async openMember(lap: LapWindow | null, record: SessionCaptureRecord): Promise<void> {
    const key = lap ? `lap:${lap.lapId}` : "aux";
    if (this.activeKey === key && (lap !== null || this.activeLength < MAX_AUXILIARY_MEMBER_BYTES)) return;
    await this.closeMember();
    await this.startMember(lap, key, record);
  }

  async writeRecord(lap: LapWindow | null, record: SessionCaptureRecord): Promise<void> {
    if (record.kind === "frame") {
      if (lap) this.markFirstOwnedFrame();
      await this.writeFrame(record);
      this.frameCount++;
    } else {
      if (record.kind === "segment-boundary" || record.kind === "segment-context-end" || record.kind === "parser-bootstrap") this.encoder.reset();
      await this.write(markerBytes(record));
    }
    this.countRecord(record.endOffset);
  }

  /** Append a frame to the open file without counting it as one of that file's source records. */
  async writeFrame(record: FrameRecord): Promise<void> {
    const [prefix, encoded] = encodeStreamingFrame(this.encoder, record.frame, this.activeLength, record.frameTimeMs);
    try {
      if (this.queueWrite(prefix)) await this.flushWrites();
      if (this.queueWrite(encoded)) await this.flushWrites();
    } catch (error) { throw writeFailure(error); }
    this.activeLength += prefix.length + encoded.length;
    this.outputBytes += prefix.length + encoded.length;
    this.activeLastTimestamp = record.frameTimeMs;
  }

  /** Hold a record until the completion frame behind it has reached the lap file. */
  holdBack(record: HeldBackRecord): void {
    this.heldBackRecords.push(record);
    if (record.kind === "segment-context-end") this.encoder.reset();
  }

  async writeHeldBackRecords(): Promise<void> {
    for (const record of this.heldBackRecords) {
      await this.openMember(null, record);
      await this.write(markerBytes(record));
      this.countRecord(record.endOffset);
    }
    this.heldBackRecords.length = 0;
  }

  isLapOpen(lapId: string): boolean {
    return this.activeChunkIndex === this.lapChunkIndex.get(lapId);
  }

  updateLap(lapId: string, changes: Partial<Pick<Chunk, "ownedFrameCount" | "trailingContextFrameCount">>): void {
    const index = this.lapChunkIndex.get(lapId)!;
    this.chunks[index] = { ...this.chunks[index]!, ...changes };
  }

  async closeMember(): Promise<void> {
    const handle = this.handle;
    if (!handle) return;
    try {
      await this.flushWrites();
      await handle.sync();
    } finally {
      this.handle = null;
      await handle.close();
    }
    const chunk = this.chunks[this.activeChunkIndex]!;
    this.chunks[this.activeChunkIndex] = Schema.decodeSync(ChunkSchema)({
      ...chunk,
      byteLength: this.activeLength,
      recordCount: this.activeRecords,
      sourceEnd: this.recordCount,
      sourceByteEnd: this.sourceByteEnd,
      lastTimestamp: this.activeLastTimestamp,
    });
    if (chunk.kind === "lap") this.completedLaps++;
    this.activeKey = null;
    this.activeRecords = 0;
    this.activeLength = 0;
  }

  /** Release the open file after a failure without flushing what is still queued. */
  async abandon(): Promise<void> {
    await this.handle?.close();
  }

  private async startMember(lap: LapWindow | null, key: string, record: SessionCaptureRecord): Promise<void> {
    if (lap && this.lapChunkIndex.has(lap.lapId)) throw new SplitFailure("FORMAT", "A completed lap file cannot be reopened");
    const timestamp = record.kind === "frame" ? record.frameTimeMs : undefined;
    const index = this.chunks.length;
    const chunk = emptyChunk(index, lap, this.sourceRevision, this.recordCount, record.offset, timestamp);
    this.chunks.push(chunk);
    if (lap) this.lapChunkIndex.set(lap.lapId, index);
    this.activeChunkIndex = index;
    this.activeKey = key;
    this.activeLastTimestamp = timestamp;
    this.handle = await open(join(this.outputDirectory, chunk.path), "wx");
    await this.write(Buffer.concat([encodeMetaFrame(0), encodeSparseCaptureFormatFrame()]));
    if (lap?.parserCheckpoint) await this.write(encodeParserBootstrapFrame(this.gameId, lap.parserCheckpoint));
    if (lap) this.encoder.requestCheckpoint(); else this.encoder.reset();
  }

  private markFirstOwnedFrame(): void {
    const chunk = this.chunks[this.activeChunkIndex]!;
    if (chunk.ownedFrameByteOffset === undefined) {
      this.chunks[this.activeChunkIndex] = { ...chunk, ownedFrameByteOffset: this.activeLength };
    }
  }

  private countRecord(endOffset: number): void {
    this.activeRecords++;
    this.recordCount++;
    this.sourceByteEnd = endOffset;
  }

  private async write(bytes: Buffer): Promise<void> {
    try { if (this.queueWrite(bytes)) await this.flushWrites(); }
    catch (error) { throw writeFailure(error); }
    this.activeLength += bytes.length;
    this.outputBytes += bytes.length;
  }

  /** Queue bytes for the open file; true means the queue is full and must be flushed. */
  private queueWrite(bytes: Buffer): boolean {
    this.signal.throwIfAborted();
    if (!this.handle) throw new SplitFailure("IO", "No active capture file");
    if (bytes.length === 0) return false;
    this.pendingWrites.push(bytes);
    this.pendingWriteBytes += bytes.length;
    // Bound retained source buffers without copying payloads or issuing one write per prefix.
    return this.pendingWrites.length >= 128 || this.pendingWriteBytes >= 1024 * 1024;
  }

  private async flushWrites(): Promise<void> {
    if (!this.handle) throw new SplitFailure("IO", "No active capture file");
    const pendingWrites = this.pendingWrites;
    while (pendingWrites.length > 0) {
      this.signal.throwIfAborted();
      const { bytesWritten } = await this.handle.writev(pendingWrites);
      if (bytesWritten === 0) throw new SplitFailure("IO", "Capture writer made no write progress");
      let consumed = 0;
      let remaining = bytesWritten;
      while (consumed < pendingWrites.length && remaining >= pendingWrites[consumed]!.length) {
        remaining -= pendingWrites[consumed]!.length;
        consumed++;
      }
      if (consumed > 0) {
        pendingWrites.copyWithin(0, consumed);
        pendingWrites.length -= consumed;
      }
      if (remaining > 0) pendingWrites[0] = pendingWrites[0]!.subarray(remaining);
    }
    this.pendingWriteBytes = 0;
  }
}
