import { encodeMetaFrame, encodeSessionMetadataRecord, encodeSparseCaptureFormatFrame, META_FRAME_BYTES, type SessionCaptureRecord } from "./framing";
import { encodeGenericSparseFrame, genericFrameIdentity } from "./generic-sparse";
import {
  COMPACT_FILE_HEADER_BYTES, decodeChunkSections, decodeFileHeader, decodeIndex, GROUP_ENTRY_BYTES, isCompactCapture, MAX_RECORD_BYTES,
  ORDER_EXTENDED_FRAME, ORDER_METADATA, readIndexByteLength, SIDE_LENGTHS_BYTES, TRAILER_BYTES, WORD_BYTES, wordCount,
  type ChunkSections, type CompactCaptureIndex, type CompactChunk,
} from "./compact-format";
import { MAX_DECOMPRESSED_CAPTURE_BYTES } from "./limits";
import { decodeMetaRecord } from "./meta-record";

/** One chunk never covers more of the source than this, so a bad offset cannot cause a huge allocation. */
const MAX_CHUNK_SOURCE_BYTES = 4 * MAX_RECORD_BYTES;
/** Holds the index of about 145 chunks, so most files need one read to find their chunks. */
const TAIL_BYTES = 4096;

type FrameRecord = Extract<SessionCaptureRecord, { kind: "frame" }>;

/** A stored compact capture: `Bun.file(path)` or a `Blob`. */
interface CompactCaptureFile {
  readonly size: number;
  slice(start?: number, end?: number): Blob;
}

async function readRange(file: CompactCaptureFile, start: number, end: number): Promise<Buffer> {
  return Buffer.from(await file.slice(start, end).arrayBuffer());
}

export async function isCompactCaptureFile(file: CompactCaptureFile): Promise<boolean> {
  return isCompactCapture(await readRange(file, 0, 4));
}

export async function readCompactCaptureIndex(file: CompactCaptureFile): Promise<CompactCaptureIndex> {
  const { size } = file;
  const tailStart = Math.max(COMPACT_FILE_HEADER_BYTES, size - TAIL_BYTES);
  const [header, tail] = await Promise.all([readRange(file, 0, COMPACT_FILE_HEADER_BYTES), readRange(file, tailStart, size)]);
  decodeFileHeader(header);
  if (tail.length < TRAILER_BYTES) throw new Error("Truncated compact capture: index is missing");
  const indexBytes = readIndexByteLength(tail.subarray(tail.length - TRAILER_BYTES));
  if (indexBytes > size - COMPACT_FILE_HEADER_BYTES) throw new Error("Truncated compact capture index");
  const index = indexBytes <= tail.length ? tail.subarray(tail.length - indexBytes) : await readRange(file, size - indexBytes, size);
  return decodeIndex(index, size);
}

class ByteCursor {
  private readonly bytes: Uint8Array;
  private readonly end: number;
  private at: number;

  constructor(bytes: Uint8Array, start: number, end: number) {
    if (end > bytes.length) throw new Error("Truncated compact capture chunk stream");
    this.bytes = bytes;
    this.at = start;
    this.end = end;
  }

  varint(): number {
    let value = 0;
    let scale = 1;
    for (;;) {
      if (this.at >= this.end) throw new Error("Truncated compact capture chunk stream");
      const byte = this.bytes[this.at++]!;
      value += (byte & 127) * scale;
      if (!Number.isSafeInteger(value)) throw new Error("Invalid compact capture number");
      if (byte < 128) return value;
      scale *= 128;
    }
  }

  take(length: number): Uint8Array {
    if (length > this.end - this.at) throw new Error("Truncated compact capture chunk stream");
    this.at += length;
    return this.bytes.subarray(this.at - length, this.at);
  }

  get done(): boolean { return this.at === this.end; }
}

interface GroupCursor {
  readonly byteLength: number;
  readonly words: number;
  framesLeft: number;
  bitmapAt: number;
  valueAt: number;
  readonly valueEnd: number;
  /** Position of the group's last frame in the decoded chunk, in 32-bit units. */
  previousAt: number;
}

function readGroups({ side, groupCount, frameCount, frameBytes, bitmaps, values }: ChunkSections): GroupCursor[] {
  if (side.length < groupCount * GROUP_ENTRY_BYTES + SIDE_LENGTHS_BYTES) throw new Error("Truncated compact capture group table");
  const groups: GroupCursor[] = [];
  let frames = 0;
  let decodedBytes = 0;
  let bitmapAt = 0;
  let valueAt = 0;
  for (let at = 0; at < groupCount * GROUP_ENTRY_BYTES; at += GROUP_ENTRY_BYTES) {
    const byteLength = side.readUInt32LE(at);
    const framesLeft = side.readUInt32LE(at + 4);
    const words = wordCount(byteLength);
    const valueEnd = valueAt + side.readUInt32LE(at + 8);
    if (byteLength > MAX_RECORD_BYTES) throw new Error("Compact capture frame exceeds its size limit");
    groups.push({ byteLength, words, framesLeft, bitmapAt, valueAt, valueEnd, previousAt: -1 });
    frames += framesLeft;
    decodedBytes += framesLeft * words * WORD_BYTES;
    bitmapAt += framesLeft * Math.ceil(words / 8);
    valueAt = valueEnd;
  }
  if (frames !== frameCount || decodedBytes !== frameBytes || bitmapAt !== bitmaps.length || valueAt * 4 !== values.length) {
    throw new Error("Invalid compact capture group table");
  }
  return groups;
}

/** Rebuilds a group's next frame at `at` from its previous one. */
function decodeFrame(group: GroupCursor, decoded: Uint32Array, at: number, bitmaps: Uint8Array, values: Uint32Array): void {
  const { words, previousAt } = group;
  if (previousAt < 0) decoded.fill(0, at, at + words * 2);
  else decoded.copyWithin(at, previousAt, previousAt + words * 2);
  let { bitmapAt, valueAt } = group;
  for (let first = 0; first < words; first += 8) {
    let changed = bitmaps[bitmapAt++]!;
    if (words - first < 8 && changed >> (words - first) !== 0) throw new Error("Invalid compact capture bitmap");
    while (changed !== 0) {
      const word = at + (first + 31 - Math.clz32(changed & -changed)) * 2;
      decoded[word] ^= values[valueAt++]!;
      decoded[word + 1] ^= values[valueAt++]!;
      changed &= changed - 1;
    }
  }
  if (valueAt > group.valueEnd) throw new Error("Truncated compact capture values");
  group.bitmapAt = bitmapAt;
  group.valueAt = valueAt;
  group.previousAt = at;
  group.framesLeft--;
}

function alignedWords(bytes: Buffer): Uint32Array {
  return bytes.byteOffset % 4 === 0
    ? new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4)
    : new Uint32Array(new Uint8Array(bytes).buffer);
}

/** Decodes one chunk in record order. Frames share one buffer per chunk that is never reused, so callers may keep them. */
class ChunkDecoder {
  private readonly sections: ChunkSections;
  private readonly groups: GroupCursor[];
  private readonly orderAt: number;
  private readonly times: ByteCursor;
  private readonly extras: ByteCursor;
  private readonly metadata: ByteCursor;
  private readonly timed: boolean;
  private readonly values: Uint32Array;
  private readonly decodedBytes: Buffer;
  private readonly decoded: Uint32Array;
  private decodedAt = 0;
  private framesRead = 0;
  private previousTime = 0;
  private sourceOffset: number;

  constructor(sections: ChunkSections) {
    const { side, recordCount, groupCount, frameBytes } = sections;
    this.sections = sections;
    this.groups = readGroups(sections);
    const lengthsAt = groupCount * GROUP_ENTRY_BYTES;
    this.orderAt = lengthsAt + SIDE_LENGTHS_BYTES;
    const timesAt = this.orderAt + recordCount;
    const extrasAt = timesAt + side.readUInt32LE(lengthsAt);
    const metadataAt = extrasAt + side.readUInt32LE(lengthsAt + 4);
    if (metadataAt > side.length) throw new Error("Truncated compact capture chunk stream");
    this.times = new ByteCursor(side, timesAt, extrasAt);
    this.extras = new ByteCursor(side, extrasAt, metadataAt);
    this.metadata = new ByteCursor(side, metadataAt, side.length);
    this.timed = extrasAt > timesAt;
    this.values = alignedWords(sections.values);
    this.decodedBytes = Buffer.allocUnsafeSlow(frameBytes);
    this.decoded = new Uint32Array(this.decodedBytes.buffer, this.decodedBytes.byteOffset, frameBytes / 4);
    this.sourceOffset = sections.sourceStart;
  }

  *records(): Generator<SessionCaptureRecord> {
    const { side, recordCount } = this.sections;
    for (let record = 0; record < recordCount; record++) {
      const order = side[this.orderAt + record]!;
      yield order === ORDER_METADATA ? this.readMetadata() : this.readFrame(order);
    }
    this.assertComplete();
  }

  private readMetadata(): SessionCaptureRecord {
    const offset = this.sourceOffset + this.extras.varint();
    const bytes = Buffer.from(this.metadata.take(this.extras.varint()));
    this.sourceOffset = offset + bytes.length;
    return decodeMetaRecord(bytes, offset);
  }

  private readFrame(order: number): FrameRecord {
    const { extras, decodedBytes, decodedAt } = this;
    const extended = order === ORDER_EXTENDED_FRAME;
    const group = this.groups[extended ? extras.varint() : order];
    if (!group || group.framesLeft === 0) throw new Error("Invalid compact capture record order");
    let offset = this.sourceOffset;
    let wireBytes = group.byteLength;
    let prefixDistance = 0;
    if (extended) {
      offset += extras.varint();
      wireBytes = extras.varint();
      prefixDistance = extras.varint();
    }
    const frameTimeMs = this.timed ? this.readTime() : undefined;
    decodeFrame(group, this.decoded, decodedAt, this.sections.bitmaps, this.values);
    this.decodedAt = decodedAt + group.words * 2;
    this.framesRead++;
    const endOffset = offset + (frameTimeMs === undefined ? 4 : 12) + wireBytes;
    this.sourceOffset = endOffset;
    const record: FrameRecord = { kind: "frame", offset, endOffset, frame: decodedBytes.subarray(decodedAt * 4, decodedAt * 4 + group.byteLength) };
    if (prefixDistance !== 0) record.prefixOffset = offset - prefixDistance + 1;
    if (frameTimeMs !== undefined) record.frameTimeMs = frameTimeMs;
    return record;
  }

  private readTime(): number | undefined {
    const code = this.times.varint();
    if (code === 0) return undefined;
    const difference = code - 2;
    if (code === 1) this.previousTime = this.times.varint();
    else this.previousTime += difference % 2 === 0 ? difference / 2 : -(difference + 1) / 2;
    return this.previousTime;
  }

  private assertComplete(): void {
    const { frameCount, sourceEnd } = this.sections;
    if (this.framesRead !== frameCount || this.sourceOffset !== sourceEnd || !this.times.done || !this.extras.done || !this.metadata.done ||
        this.groups.some((group) => group.valueAt !== group.valueEnd)) {
      throw new Error("Invalid compact capture chunk contents");
    }
  }
}

function decodeChunk(stored: Buffer, chunk: CompactChunk): Generator<SessionCaptureRecord> {
  return new ChunkDecoder(decodeChunkSections(stored, chunk)).records();
}

function readChunkBytes(file: CompactCaptureFile, chunk: CompactChunk): Promise<Buffer> {
  return readRange(file, chunk.fileOffset, chunk.fileOffset + chunk.storedLength);
}

interface CompactCaptureReadOptions {
  /** Chunks ending at or before this source offset are skipped unread; reading starts at a chunk boundary. */
  readonly fromOffset?: number;
  /** Drop this many leading frame records of the capture. */
  readonly skipFrames?: number;
  /** Runs before each chunk is read; a rejection stops the read. */
  readonly beforeChunk?: () => Promise<void>;
}

function* withoutLeadingFrames(records: Iterable<SessionCaptureRecord>, frames: number): Generator<SessionCaptureRecord> {
  let left = frames;
  for (const record of records) {
    if (record.kind === "frame" && left > 0) left--;
    else yield record;
  }
}

/**
 * Yields the records of the source capture, one chunk at a time, with their source offsets. Any damage throws.
 * Records come in plain iterables because awaiting each of them costs more than decoding it.
 */
export async function* iterateCompactCaptureChunks(
  file: CompactCaptureFile,
  { fromOffset = 0, skipFrames = 0, beforeChunk }: CompactCaptureReadOptions = {},
): AsyncGenerator<Iterable<SessionCaptureRecord>> {
  const { chunks } = await readCompactCaptureIndex(file);
  let framesToSkip = skipFrames;
  let position = 0;
  for (; position < chunks.length; position++) {
    const { sourceEnd, frameCount, recordCount } = chunks[position]!;
    const onlySkippedFrames = frameCount === recordCount && frameCount <= framesToSkip;
    if (sourceEnd > fromOffset && !onlySkippedFrames) break;
    framesToSkip = Math.max(0, framesToSkip - frameCount);
  }
  const load = async (chunk: CompactChunk): Promise<Buffer> => {
    await beforeChunk?.();
    return readChunkBytes(file, chunk);
  };
  let next = position < chunks.length ? load(chunks[position]!) : null;
  try {
    for (; next; position++) {
      const chunk = chunks[position]!;
      const stored = await next;
      // The next chunk is read from disk while the caller works on this one.
      next = position + 1 < chunks.length ? load(chunks[position + 1]!) : null;
      next?.catch(() => undefined);
      const records = decodeChunk(stored, chunk);
      yield framesToSkip === 0 ? records : withoutLeadingFrames(records, framesToSkip);
      framesToSkip = Math.max(0, framesToSkip - chunk.frameCount);
    }
  } finally {
    // An abandoned read must not keep the file open after the caller has stopped.
    await next?.catch(() => undefined);
  }
}

/** Repeats the source writer's choices, which the stored offsets reveal, to restore the capture's exact bytes. */
class SourceByteRestorer {
  private previous: Buffer | null = null;
  private checkpointOffset = -1;
  private readonly totalFrames: number;

  constructor(totalFrames: number) {
    this.totalFrames = totalFrames;
  }

  /** Bytes between records are the META header or sparse format markers; readers do not report either. */
  writeGap(output: Buffer, outputStart: number, start: number, end: number): void {
    const marker = encodeSparseCaptureFormatFrame();
    let at = start;
    if (start === 0 && end % marker.length === META_FRAME_BYTES) {
      encodeMetaFrame(this.totalFrames).copy(output, 0);
      at = META_FRAME_BYTES;
    }
    if ((end - at) % marker.length !== 0) throw new Error(`Compact capture has unknown source bytes at ${at}`);
    for (; at < end; at += marker.length) marker.copy(output, at - outputStart);
  }

  writeRecord(output: Buffer, outputStart: number, record: SessionCaptureRecord): void {
    const at = record.offset - outputStart;
    if (record.kind !== "frame") {
      encodeSessionMetadataRecord(record).copy(output, at);
      return;
    }
    const { frame, frameTimeMs, offset, endOffset } = record;
    const prefixBytes = frameTimeMs === undefined ? 4 : 12;
    const wireBytes = endOffset - offset - prefixBytes;
    output.writeUInt32LE(frameTimeMs === undefined ? wireBytes : (wireBytes | 0x80000000) >>> 0, at);
    if (frameTimeMs !== undefined) output.writeBigUInt64LE(BigInt(frameTimeMs), at + 4);
    if (wireBytes === frame.length) {
      frame.copy(output, at + prefixBytes);
      this.checkpointOffset = genericFrameIdentity(frame) === null ? -1 : offset;
    } else {
      if (!this.previous || this.checkpointOffset < 0) throw new Error(`Sparse frame at ${offset} has no checkpoint`);
      const delta = encodeGenericSparseFrame(frame, this.previous, offset - this.checkpointOffset);
      if (delta.length !== wireBytes) throw new Error(`Sparse frame at ${offset} cannot be restored`);
      delta.copy(output, at + prefixBytes);
    }
    this.previous = frame;
  }
}

/** Streams the exact decoded bytes of the capture this file replaces, one buffer per chunk. */
export async function* iterateCompactCaptureBytes(file: CompactCaptureFile): AsyncGenerator<Buffer> {
  const { chunks, sourceByteLength, totalFrames } = await readCompactCaptureIndex(file);
  const restorer = new SourceByteRestorer(totalFrames);
  let at = 0;
  for (const chunk of chunks) {
    if (chunk.sourceEnd - at > MAX_CHUNK_SOURCE_BYTES) throw new Error("Compact capture exceeds its size limit");
    const outputStart = at;
    const records = decodeChunk(await readChunkBytes(file, chunk), chunk);
    const output = Buffer.allocUnsafe(chunk.sourceEnd - outputStart);
    for (const record of records) {
      restorer.writeGap(output, outputStart, at, record.offset);
      restorer.writeRecord(output, outputStart, record);
      at = record.endOffset;
    }
    yield output;
  }
  if (at === sourceByteLength) return;
  if (sourceByteLength - at > MAX_CHUNK_SOURCE_BYTES) throw new Error("Compact capture exceeds its size limit");
  const tail = Buffer.allocUnsafe(sourceByteLength - at);
  restorer.writeGap(tail, at, at, sourceByteLength);
  yield tail;
}

export async function readCompactCaptureBytes(file: CompactCaptureFile): Promise<Buffer> {
  const { sourceByteLength } = await readCompactCaptureIndex(file);
  if (sourceByteLength > MAX_DECOMPRESSED_CAPTURE_BYTES) throw new Error("Compact capture exceeds its size limit");
  const output = Buffer.allocUnsafe(sourceByteLength);
  let at = 0;
  for await (const bytes of iterateCompactCaptureBytes(file)) at += bytes.copy(output, at);
  return output;
}
