import { open, rm } from "node:fs/promises";
import type { SessionCaptureRecord } from "./framing";
import { encodeMetaRecord } from "./meta-record";
import {
  CHUNK_PAYLOAD_BYTES, CHUNK_RECORDS, COMPACT_FILE_HEADER_BYTES, encodeChunk, encodeFileHeader, encodeIndex, GROUP_ENTRY_BYTES,
  MAX_CHUNK_GROUPS, MAX_RECORD_BYTES, ORDER_EXTENDED_FRAME, ORDER_METADATA, SIDE_LENGTHS_BYTES, WORD_BYTES, wordCount, type CompactChunk,
} from "./compact-format";

type FrameRecord = Extract<SessionCaptureRecord, { kind: "frame" }>;

/** Payload bytes the source stores for a frame; fewer than the frame has when it is a sparse delta. */
function frameWireBytes({ offset, endOffset, frameTimeMs }: FrameRecord): number {
  return endOffset - offset - (frameTimeMs === undefined ? 4 : 12);
}

function isSafeUnsigned(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function assertFrameRecord(record: FrameRecord): void {
  const { frame, frameTimeMs, offset, prefixOffset } = record;
  if (frame.length > MAX_RECORD_BYTES || frameWireBytes(record) < 0) throw new RangeError(`Invalid capture frame length at ${offset}`);
  if (frameTimeMs !== undefined && !isSafeUnsigned(frameTimeMs)) throw new RangeError("Invalid frameTimeMs");
  if (prefixOffset !== undefined && (!isSafeUnsigned(prefixOffset) || prefixOffset > offset)) throw new RangeError("Invalid prefixOffset");
}

/** Append-only bytes that keep their allocation between chunks. */
class ByteSink {
  bytes: Uint8Array;
  length = 0;

  constructor(capacity: number) {
    this.bytes = new Uint8Array(capacity);
  }

  reserve(extra: number): void {
    const needed = this.length + extra;
    if (needed <= this.bytes.length) return;
    const grown = new Uint8Array(Math.max(needed, this.bytes.length * 2));
    grown.set(this.bytes.subarray(0, this.length));
    this.bytes = grown;
  }

  append(bytes: Uint8Array): void {
    this.reserve(bytes.length);
    this.bytes.set(bytes, this.length);
    this.length += bytes.length;
  }

  varint(value: number): void {
    this.reserve(8);
    let rest = value;
    while (rest >= 128) {
      this.bytes[this.length++] = (rest % 128) | 128;
      rest = Math.floor(rest / 128);
    }
    this.bytes[this.length++] = rest;
  }

  written(): Uint8Array {
    return this.bytes.subarray(0, this.length);
  }
}

/** Frames of one packet id and length; each is stored as its difference from the one before. */
class FrameGroup {
  readonly byteLength: number;
  readonly words: number;
  current: Uint32Array;
  currentBytes: Uint8Array;
  previous: Uint32Array;
  previousBytes: Uint8Array;
  readonly bitmaps: ByteSink;
  values: Uint32Array;
  valueCount = 0;
  frames = 0;
  order = -1;

  constructor(byteLength: number) {
    this.byteLength = byteLength;
    this.words = wordCount(byteLength);
    this.current = new Uint32Array(this.words * 2);
    this.currentBytes = new Uint8Array(this.current.buffer);
    this.previous = new Uint32Array(this.words * 2);
    this.previousBytes = new Uint8Array(this.previous.buffer);
    this.bitmaps = new ByteSink(Math.ceil(this.words / 8) * 16);
    this.values = new Uint32Array(this.words * 2);
  }

  append(frame: Uint8Array): void {
    const { words, current, previous, bitmaps } = this;
    this.currentBytes.set(frame);
    if (this.valueCount + words * 2 > this.values.length) {
      const grown = new Uint32Array(Math.max(this.valueCount + words * 2, this.values.length * 2));
      grown.set(this.values.subarray(0, this.valueCount));
      this.values = grown;
    }
    bitmaps.reserve(Math.ceil(words / 8));
    const values = this.values;
    let valueCount = this.valueCount;
    for (let first = 0; first < words; first += 8) {
      const end = Math.min(first + 8, words);
      let changed = 0;
      for (let word = first; word < end; word++) {
        const low = current[word * 2]! ^ previous[word * 2]!;
        const high = current[word * 2 + 1]! ^ previous[word * 2 + 1]!;
        if ((low | high) === 0) continue;
        changed |= 1 << (word - first);
        values[valueCount++] = low;
        values[valueCount++] = high;
      }
      bitmaps.bytes[bitmaps.length++] = changed;
    }
    this.valueCount = valueCount;
    this.frames++;
    this.current = previous;
    this.previous = current;
    const bytes = this.currentBytes;
    this.currentBytes = this.previousBytes;
    this.previousBytes = bytes;
  }

  reset(): void {
    this.previous.fill(0);
    this.bitmaps.length = 0;
    this.valueCount = 0;
    this.frames = 0;
    this.order = -1;
  }
}

/**
 * Encodes ordered capture records into a compact capture. `append` and `finish`
 * return the bytes to write next, so no more than one chunk is held in memory.
 */
export class CompactCaptureEncoder {
  private readonly pooledGroups = new Map<number, FrameGroup>();
  private readonly groups: FrameGroup[] = [];
  private readonly order = new Uint8Array(CHUNK_RECORDS);
  private readonly times = new ByteSink(CHUNK_RECORDS * 2);
  private readonly extras = new ByteSink(256);
  private readonly metadata = new ByteSink(256);
  private readonly side = new ByteSink(CHUNK_RECORDS * 4);
  private readonly bitmaps = new ByteSink(1024);
  private readonly values = new ByteSink(1024);
  private readonly chunks: CompactChunk[] = [];
  private fileOffset = 0;
  private recordCount = 0;
  private frameCount = 0;
  private frameBytes = 0;
  private timed = false;
  private previousTime = 0;
  private sourceStart = 0;
  private sourceEnd = 0;

  /** Returns a finished chunk when this record starts a new one. The record's bytes are copied. */
  append(record: SessionCaptureRecord): Buffer | null {
    if (!Number.isSafeInteger(record.offset) || !Number.isSafeInteger(record.endOffset) || record.offset < this.sourceEnd || record.endOffset <= record.offset) {
      throw new RangeError(`Capture record at ${record.offset} is out of order`);
    }
    if (record.kind === "frame") return this.appendFrame(record);
    const bytes = encodeMetaRecord(record);
    if (bytes.length > MAX_RECORD_BYTES + COMPACT_FILE_HEADER_BYTES || bytes.length !== record.endOffset - record.offset) {
      throw new RangeError(`Capture metadata at ${record.offset} does not match its length`);
    }
    const chunk = this.isFull(bytes.length) ? this.takeChunk() : null;
    const gap = this.beginRecord(record);
    this.order[this.recordCount++] = ORDER_METADATA;
    this.extras.varint(gap);
    this.extras.varint(bytes.length);
    this.metadata.append(bytes);
    return chunk;
  }

  /** `sourceByteLength` covers bytes after the last record; `totalFrames` comes from the source's META header. */
  finish(options: { sourceByteLength?: number; totalFrames?: number } = {}): Buffer {
    const { sourceByteLength = this.sourceEnd, totalFrames = 0 } = options;
    if (!Number.isSafeInteger(sourceByteLength) || sourceByteLength < this.sourceEnd) throw new RangeError("Capture length ends before its last record");
    const chunk = this.recordCount > 0 ? this.takeChunk() : encodeFileHeaderAt(this.fileOffset);
    const index = encodeIndex({ chunks: this.chunks, sourceByteLength, totalFrames });
    return Buffer.concat([chunk, index]);
  }

  private appendFrame(record: FrameRecord): Buffer | null {
    assertFrameRecord(record);
    const { frame } = record;
    const paddedBytes = wordCount(frame.length) * WORD_BYTES;
    let group = this.groupFor(frame);
    const needsGroup = group.order < 0 && this.groups.length === MAX_CHUNK_GROUPS;
    const chunk = needsGroup || this.isFull(paddedBytes) ? this.takeChunk() : null;
    if (chunk) group = this.groupFor(frame);
    if (group.order < 0) group.order = this.groups.push(group) - 1;
    this.appendPosition(record, group.order);
    this.appendTime(record.frameTimeMs);
    group.append(frame);
    this.frameCount++;
    this.frameBytes += paddedBytes;
    return chunk;
  }

  private appendPosition(record: FrameRecord, groupOrder: number): void {
    const { offset, prefixOffset } = record;
    const wireBytes = frameWireBytes(record);
    const gap = this.beginRecord(record);
    if (gap === 0 && wireBytes === record.frame.length && prefixOffset === undefined) {
      this.order[this.recordCount++] = groupOrder;
      return;
    }
    this.order[this.recordCount++] = ORDER_EXTENDED_FRAME;
    this.extras.varint(groupOrder);
    this.extras.varint(gap);
    this.extras.varint(wireBytes);
    this.extras.varint(prefixOffset === undefined ? 0 : offset - prefixOffset + 1);
  }

  /** 0: none, 1: absolute value follows, otherwise the zigzag difference plus 2. */
  private appendTime(frameTimeMs: number | undefined): void {
    if (frameTimeMs === undefined) {
      this.times.varint(0);
      return;
    }
    this.timed = true;
    const difference = frameTimeMs - this.previousTime;
    this.previousTime = frameTimeMs;
    if (Math.abs(difference) >= 2 ** 31) {
      this.times.varint(1);
      this.times.varint(frameTimeMs);
    } else {
      this.times.varint((difference < 0 ? -difference * 2 - 1 : difference * 2) + 2);
    }
  }

  private groupFor(frame: Uint8Array): FrameGroup {
    // Byte 6 is the packet id in every F1 packet header.
    const key = frame.length * 256 + (frame.length > 6 ? frame[6]! : 0);
    let group = this.pooledGroups.get(key);
    if (!group) {
      group = new FrameGroup(frame.length);
      this.pooledGroups.set(key, group);
    }
    return group;
  }

  private isFull(extraBytes: number): boolean {
    return this.recordCount === CHUNK_RECORDS ||
      (this.recordCount > 0 && this.frameBytes + this.metadata.length + extraBytes > CHUNK_PAYLOAD_BYTES);
  }

  private beginRecord(record: SessionCaptureRecord): number {
    if (this.recordCount === 0) {
      this.sourceStart = record.offset;
      this.sourceEnd = record.offset;
    }
    const gap = record.offset - this.sourceEnd;
    this.sourceEnd = record.endOffset;
    return gap;
  }

  private takeChunk(): Buffer {
    const { groups, order, times, extras, metadata, side, bitmaps, values, recordCount, frameCount, frameBytes, sourceStart, sourceEnd } = this;
    const groupTable = Buffer.allocUnsafe(groups.length * GROUP_ENTRY_BYTES + SIDE_LENGTHS_BYTES);
    side.length = 0;
    bitmaps.length = 0;
    values.length = 0;
    groups.forEach((group, index) => {
      groupTable.writeUInt32LE(group.byteLength, index * GROUP_ENTRY_BYTES);
      groupTable.writeUInt32LE(group.frames, index * GROUP_ENTRY_BYTES + 4);
      groupTable.writeUInt32LE(group.valueCount, index * GROUP_ENTRY_BYTES + 8);
      bitmaps.append(group.bitmaps.written());
      values.append(new Uint8Array(group.values.buffer, 0, group.valueCount * 4));
    });
    if (!this.timed) times.length = 0;
    groupTable.writeUInt32LE(times.length, groups.length * GROUP_ENTRY_BYTES);
    groupTable.writeUInt32LE(extras.length, groups.length * GROUP_ENTRY_BYTES + 4);
    side.append(groupTable);
    side.append(order.subarray(0, recordCount));
    side.append(times.written());
    side.append(extras.written());
    side.append(metadata.written());
    const chunk = encodeChunk({
      recordCount, frameCount, groupCount: groups.length, frameBytes, sourceStart, sourceEnd,
      side: asBuffer(side), bitmaps: asBuffer(bitmaps), values: asBuffer(values),
    });
    const fileHeader = encodeFileHeaderAt(this.fileOffset);
    const fileOffset = this.fileOffset + fileHeader.length;
    this.chunks.push({ fileOffset, storedLength: chunk.length, sourceStart, sourceEnd, recordCount, frameCount });
    this.fileOffset = fileOffset + chunk.length;
    this.resetChunk();
    return fileHeader.length === 0 ? chunk : Buffer.concat([fileHeader, chunk]);
  }

  private resetChunk(): void {
    if (this.pooledGroups.size > MAX_CHUNK_GROUPS || this.frameBytes > CHUNK_PAYLOAD_BYTES) this.pooledGroups.clear();
    else for (const group of this.pooledGroups.values()) group.reset();
    this.groups.length = 0;
    this.times.length = 0;
    this.extras.length = 0;
    this.metadata.length = 0;
    this.recordCount = 0;
    this.frameCount = 0;
    this.frameBytes = 0;
    this.timed = false;
    this.previousTime = 0;
  }
}

function encodeFileHeaderAt(fileOffset: number): Buffer {
  return fileOffset === 0 ? encodeFileHeader() : Buffer.alloc(0);
}

function asBuffer(sink: ByteSink): Buffer {
  return Buffer.from(sink.bytes.buffer, 0, sink.length);
}

/** Writes and syncs a new compact capture. A failed write leaves no file; an existing file is never replaced. */
export async function writeCompactCaptureFile(
  path: string,
  records: Iterable<SessionCaptureRecord> | AsyncIterable<SessionCaptureRecord>,
  options: { sourceByteLength?: number; totalFrames?: number } = {},
): Promise<{ byteLength: number }> {
  const file = await open(path, "wx");
  let byteLength = 0;
  try {
    const encoder = new CompactCaptureEncoder();
    const write = async (bytes: Buffer): Promise<void> => {
      await file.appendFile(bytes);
      byteLength += bytes.length;
    };
    for await (const record of records) {
      const chunk = encoder.append(record);
      if (chunk) await write(chunk);
    }
    await write(encoder.finish(options));
    await file.sync();
    await file.close();
  } catch (error) {
    await file.close().catch(() => undefined);
    await rm(path, { force: true });
    throw error;
  }
  return { byteLength };
}
