import { readAMS2DumpFramesFromBuffer, hasAMS2DumpMagic, AMS2_DUMP_MAGIC } from "@raceiq/capture-formats/ams2/dump";
import {
  IRACING_DUMP_LEGACY_VERSION,
  IRACING_DUMP_MAGIC,
  IRACING_DUMP_VERSION,
  readIRacingFramesFromBuffer,
} from "@raceiq/capture-formats/iracing/dump-decoder";
import { IRACING_RAW_MAX_PAYLOAD, isIRacingRawRecordType } from "@raceiq/capture-formats/iracing/raw-dump";
import { IRACING_MAX_SOURCE_FRAME_SIZE } from "@raceiq/capture-formats/iracing/source-frame";
import { hasKunosDumpMagic, readKunosFramesFromBuffer } from "@raceiq/capture-formats/kunos/dump";
import { ACC_PACKED_MAGIC, ACEVO_PACKED_MAGIC, packTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import {
  hasLMUDumpMagic,
  LMU_DUMP_LEGACY_VERSION,
  LMU_DUMP_MAGIC,
  LMU_DUMP_VERSION,
  readLMUFramesFromBuffer,
} from "@raceiq/capture-formats/lmu/dump-decoder";
import { LMU_MAX_SOURCE_FRAME_SIZE } from "@raceiq/capture-formats/lmu/source-frame";
import { iterateSessionCaptureRecords, iterateSessionCaptureRecordsAsync } from "@raceiq/capture-formats/session/framing";
import type { GameId } from "@raceiq/shared/games/ids";

const KUNOS_DUMP_MAGIC = Buffer.from("ACCTEST\0", "ascii");
const DUMP_HEADER_SIZE = 16;
const TYPED_RECORD_HEADER_SIZE = 5;
const AMS2_MAX_FRAME_BYTES = 1024 * 1024 + 24;

export interface DumpSourceFrame {
  kind: "frame";
  frame: Buffer;
  frameTimeMs?: number;
}

type Triplet = { physics: Buffer; graphics: Buffer; staticData: Buffer };

function packKunos(gameId: GameId, triplet: Triplet): Buffer {
  // ACC resolves car and track from the static page; Evo frames carry 0 like live capture.
  return gameId === "acc"
    ? packTriplet(ACC_PACKED_MAGIC, -1, -1, triplet.physics, triplet.graphics, triplet.staticData)
    : packTriplet(ACEVO_PACKED_MAGIC, 0, 0, triplet.physics, triplet.graphics, triplet.staticData);
}

function* kunosFrames(gameId: GameId, bytes: Buffer): Generator<Buffer> {
  for (const triplet of readKunosFramesFromBuffer(bytes)) yield packKunos(gameId, triplet);
}

/** Frames of a recognised game dump format, or null when `bytes` is not one. */
function formatFrames(gameId: GameId, bytes: Buffer): Iterable<Buffer> | null {
  if ((gameId === "acc" || gameId === "ac-evo") && hasKunosDumpMagic(bytes)) return kunosFrames(gameId, bytes);
  if (gameId === "lmu" && hasLMUDumpMagic(bytes)) return readLMUFramesFromBuffer(bytes);
  if (gameId === "iracing" && bytes.subarray(0, IRACING_DUMP_MAGIC.length).equals(IRACING_DUMP_MAGIC)) {
    return readIRacingFramesFromBuffer(bytes);
  }
  if (gameId === "ams2" && hasAMS2DumpMagic(bytes)) return readAMS2DumpFramesFromBuffer(bytes);
  return null;
}

function captureFrame(record: { frame: Buffer; frameTimeMs?: number }): DumpSourceFrame {
  return record.frameTimeMs === undefined
    ? { kind: "frame", frame: record.frame }
    : { kind: "frame", frame: record.frame, frameTimeMs: record.frameTimeMs };
}

/**
 * Source frames a recording replays through the parser, for every dump format
 * RaceIQ has written: `.riqdump` (raw records are skipped), legacy `.bin`
 * dumps, and capture-framed recordings. `bytes` is uncompressed. This is the
 * reference decoding: it delegates to the capture-format readers.
 */
export function* dumpSourceFrames(gameId: GameId, bytes: Buffer): Generator<DumpSourceFrame> {
  const frames = formatFrames(gameId, bytes);
  if (frames) {
    for (const frame of frames) yield { kind: "frame", frame };
    return;
  }
  for (const record of iterateSessionCaptureRecords(bytes, undefined, { strict: true })) {
    if (record.kind === "frame") yield captureFrame(record);
  }
}

/** Bounded pull reader over an uncompressed byte stream. */
class StreamCursor {
  private pending: Buffer = Buffer.alloc(0);
  private done = false;
  private readonly iterator: AsyncIterator<Uint8Array>;

  constructor(source: AsyncIterable<Uint8Array>) {
    this.iterator = source[Symbol.asyncIterator]();
  }

  /** Buffers at least `length` bytes; false at end of stream. */
  async fill(length: number): Promise<boolean> {
    while (this.pending.length < length && !this.done) {
      const next = await this.iterator.next();
      if (next.done) this.done = true;
      else this.pending = this.pending.length ? Buffer.concat([this.pending, next.value]) : Buffer.from(next.value);
    }
    return this.pending.length >= length;
  }

  peek(length: number): Buffer {
    return this.pending.subarray(0, length);
  }

  /** Removes and returns `length` buffered bytes (a copy, so callers may keep it). */
  take(length: number): Buffer {
    const out = Buffer.from(this.pending.subarray(0, length));
    this.pending = this.pending.subarray(length);
    return out;
  }

  /** Remaining stream, starting with whatever is buffered. */
  async *rest(): AsyncGenerator<Uint8Array> {
    if (this.pending.length) yield this.pending;
    this.pending = Buffer.alloc(0);
    while (!this.done) {
      const next = await this.iterator.next();
      if (next.done) this.done = true;
      else yield next.value;
    }
  }

  async close(): Promise<void> {
    await this.iterator.return?.();
  }
}

async function* typedRecords(cursor: StreamCursor, maxRecords: number): AsyncGenerator<{ type: number; payload: Buffer }> {
  for (let count = 0; count < maxRecords && await cursor.fill(TYPED_RECORD_HEADER_SIZE); count++) {
    const header = cursor.peek(TYPED_RECORD_HEADER_SIZE);
    const type = header.readUInt8(0);
    const size = header.readUInt32LE(1);
    if (!await cursor.fill(TYPED_RECORD_HEADER_SIZE + size)) return;
    cursor.take(TYPED_RECORD_HEADER_SIZE);
    yield { type, payload: cursor.take(size) };
  }
}

interface DumpHeader {
  hasHeader: boolean;
  magic: Buffer;
  version: number;
  declared: number;
  maxRecords: number;
}

async function readDumpHeader(cursor: StreamCursor): Promise<DumpHeader> {
  const hasHeader = await cursor.fill(DUMP_HEADER_SIZE);
  const header = cursor.peek(DUMP_HEADER_SIZE);
  const declared = hasHeader ? header.readUInt32LE(12) : 0;
  return {
    hasHeader,
    magic: header.subarray(0, 8),
    version: hasHeader ? header.readUInt32LE(8) : -1,
    declared,
    maxRecords: declared === 0 ? Number.MAX_SAFE_INTEGER : declared,
  };
}

/** Mirrors readKunosFramesFromBuffer: a poll flushes on the next physics record; static carries forward. */
async function* kunosFramesAsync(gameId: GameId, cursor: StreamCursor, { version, maxRecords }: DumpHeader): AsyncGenerator<Buffer> {
  if (version !== 2 && version !== 3) return;
  cursor.take(DUMP_HEADER_SIZE);
  let physics: Buffer | null = null;
  let graphics: Buffer | null = null;
  let staticData: Buffer = Buffer.alloc(0);
  for await (const { type, payload } of typedRecords(cursor, maxRecords)) {
    if (type === 0) {
      if (physics && graphics && staticData.length) yield packKunos(gameId, { physics, graphics, staticData });
      physics = payload;
      graphics = null;
    } else if (type === 1) graphics = payload;
    else if (type === 2) staticData = payload;
  }
  if (physics && graphics && staticData.length) yield packKunos(gameId, { physics, graphics, staticData });
}

async function* lmuFramesAsync(cursor: StreamCursor, { version, maxRecords }: DumpHeader): AsyncGenerator<Buffer> {
  if (version !== LMU_DUMP_LEGACY_VERSION && version !== LMU_DUMP_VERSION) return;
  cursor.take(DUMP_HEADER_SIZE);
  for await (const { type, payload } of typedRecords(cursor, maxRecords)) {
    if (type !== 0) {
      if (version === LMU_DUMP_LEGACY_VERSION) return;
      continue;
    }
    if (payload.length === 0 || payload.length > LMU_MAX_SOURCE_FRAME_SIZE) return;
    yield payload;
  }
}

async function* iracingFramesAsync(cursor: StreamCursor, { version, maxRecords }: DumpHeader): AsyncGenerator<Buffer> {
  if (version !== IRACING_DUMP_LEGACY_VERSION && version !== IRACING_DUMP_VERSION) return;
  cursor.take(DUMP_HEADER_SIZE);
  // The declared count covers processed frames only.
  let frames = 0;
  for await (const { type, payload } of typedRecords(cursor, Number.MAX_SAFE_INTEGER)) {
    if (frames >= maxRecords) return;
    if (isIRacingRawRecordType(type) && version === IRACING_DUMP_VERSION) {
      if (payload.length > IRACING_RAW_MAX_PAYLOAD) return;
      continue;
    }
    if (type !== 0 || payload.length === 0 || payload.length > IRACING_MAX_SOURCE_FRAME_SIZE) return;
    frames++;
    yield payload;
  }
}

async function* ams2FramesAsync(cursor: StreamCursor, { version, declared }: DumpHeader): AsyncGenerator<Buffer> {
  if (version !== 1) throw new Error("Invalid AMS2 dump header or version");
  cursor.take(DUMP_HEADER_SIZE);
  let count = 0;
  while (await cursor.fill(1)) {
    if (!await cursor.fill(4)) throw new Error("Truncated AMS2 dump length");
    const size = cursor.peek(4).readUInt32LE(0);
    if (size < 24 || size > AMS2_MAX_FRAME_BYTES) throw new Error("Invalid AMS2 dump frame length");
    if (!await cursor.fill(4 + size)) throw new Error("Truncated AMS2 dump frame");
    cursor.take(4);
    yield cursor.take(size);
    count++;
  }
  if (declared !== 0 && declared !== count) throw new Error("AMS2 dump frame count mismatch");
}

/** Frames of a recognised game dump format, or null when the stream is not one. */
function formatFramesAsync(gameId: GameId, cursor: StreamCursor, header: DumpHeader): AsyncGenerator<Buffer> | null {
  if (!header.hasHeader) return null;
  if ((gameId === "acc" || gameId === "ac-evo") && header.magic.equals(KUNOS_DUMP_MAGIC)) {
    return kunosFramesAsync(gameId, cursor, header);
  }
  if (gameId === "lmu" && header.magic.equals(LMU_DUMP_MAGIC)) return lmuFramesAsync(cursor, header);
  if (gameId === "iracing" && header.magic.equals(IRACING_DUMP_MAGIC)) return iracingFramesAsync(cursor, header);
  if (gameId === "ams2" && header.magic.equals(AMS2_DUMP_MAGIC)) return ams2FramesAsync(cursor, header);
  return null;
}

/**
 * Streaming equivalent of `dumpSourceFrames`: holds one record at a time, so
 * large dumps never sit in memory whole. Kept frame-for-frame identical to the
 * reference decoding (fixture creation checks both).
 */
export async function* dumpSourceFramesAsync(gameId: GameId, source: AsyncIterable<Uint8Array>): AsyncGenerator<DumpSourceFrame> {
  const cursor = new StreamCursor(source);
  try {
    const frames = formatFramesAsync(gameId, cursor, await readDumpHeader(cursor));
    if (frames) {
      for await (const frame of frames) yield { kind: "frame", frame };
      return;
    }
    for await (const record of iterateSessionCaptureRecordsAsync(cursor.rest(), { strict: true })) {
      if (record.kind === "frame") yield captureFrame(record);
    }
  } finally {
    await cursor.close();
  }
}
