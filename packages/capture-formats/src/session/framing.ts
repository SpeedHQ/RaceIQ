import { decodeLmuSparseFrame, isLmuSparseFrame, isLmuSparseSourceFrame } from "./lmu-sparse";
import { decodeKunosSparseFrame, isKunosSparseFrame, kunosSourceMagic } from "./kunos-sparse";
import { decodeGenericSparseFrame, genericFrameIdentity, isGenericSparseFrame } from "./generic-sparse";
import { gzip, gzipSync, gunzip, gunzipSync } from "node:zlib";
import { promisify } from "node:util";
import { MAX_DECOMPRESSED_CAPTURE_BYTES } from "./limits";
import { ACC_BROADCAST_CAPTURE_MAGIC, decodeAccBroadcastCaptureRecord, type RecordedAccBroadcastBatch } from "../acc/broadcast-capture";
export type { PortableCaptureIdentity, PortableLapIdentity } from "./original-source";
export { MAX_DECOMPRESSED_CAPTURE_BYTES } from "./limits";

function isLmuSourceFrame(frame: Buffer): boolean {
  return isLmuSparseSourceFrame(frame);
}
export const META_FRAME_MAGIC = 0xffffffff;
const META_FRAME_PAYLOAD_BYTES = 4;
export const META_FRAME_BYTES = 8 + META_FRAME_PAYLOAD_BYTES;
const MARKER_PAYLOAD_BYTES = 8;
const SPARSE_DISTANCE_OFFSET = 4;
const GENERIC_SPARSE_DISTANCE_OFFSET = 5;
export const SEGMENT_BOUNDARY_MAGIC = 0x4d474553;
export const SEGMENT_BOUNDARY_VERSION = 1;
export const SEGMENT_CONTEXT_MAGIC = 0x58544753;
export const SEGMENT_CONTEXT_VERSION = 1;
export const SEGMENT_CONTEXT_END_MAGIC = 0x454e4353;
export const SESSION_CLOCK_ANCHOR_MAGIC = 0x31414352;
export const SESSION_CLOCK_ANCHOR_VERSION = 1;
export const PARSER_BOOTSTRAP_MAGIC = 0x54425043;
export const PARSER_BOOTSTRAP_VERSION = 1;
/** Native frames between live parser-state anchors; bounds parser context copied at capture rotation. */
export const PARSER_ANCHOR_INTERVAL = 64;
type ParserBootstrapGameId = "acc" | "ac-evo" | "f1-2025" | "fm-2023" | "iracing" | "lmu" | "ams2" | "gt7" | "raceroom";
const CAPTURE_GAME_IDS = ["acc", "ac-evo", "f1-2025", "fm-2023", "iracing", "lmu", "ams2", "gt7", "raceroom"] as const;
export const SPARSE_CAPTURE_FORMAT_MAGIC = 0x31505352;
export const SPARSE_CAPTURE_FORMAT_VERSION = 1;
export const SESSION_SEGMENT_BOUNDARY = Symbol("session-segment-boundary");
export const SESSION_SEGMENT_CONTEXT = Symbol("session-segment-context");
export const SESSION_SEGMENT_CONTEXT_END = Symbol("session-segment-context-end");
type ParserBootstrapRecord = {
  kind: "parser-bootstrap";
  offset: number;
  gameId: ParserBootstrapGameId;
  formatVersion: number;
  payload: Buffer;
};
type ParserBootstrapPayload = Omit<ParserBootstrapRecord, "offset" | "endOffset">;
export type SessionCaptureRecord =
  | { kind: "frame"; offset: number; endOffset: number; prefixOffset?: number; frame: Buffer; frameTimeMs?: number }
  | { kind: "clock-anchor"; offset: number; endOffset: number; frameTimeMs: number; utcTimeMs: number }
  | { kind: "segment-boundary"; offset: number; endOffset: number }
  | { kind: "segment-context"; offset: number; endOffset: number }
  | { kind: "segment-context-end"; offset: number; endOffset: number }
  | { kind: "acc-broadcast"; offset: number; endOffset: number; bytes: Buffer; batch: RecordedAccBroadcastBatch }
  | { kind: "acc-broadcast-malformed"; offset: number; endOffset: number; bytes: Buffer; reason: string }
  | { kind: "metadata"; offset: number; endOffset: number; bytes: Buffer }
  | (ParserBootstrapRecord & { endOffset: number });

const gunzipAsync = promisify(gunzip);
const gzipAsync = promisify(gzip);

export function encodeMetaFrame(totalFrames = 0): Buffer {
  const header = Buffer.allocUnsafe(META_FRAME_BYTES);
  header.writeUInt32LE(META_FRAME_MAGIC, 0);
  header.writeUInt32LE(META_FRAME_PAYLOAD_BYTES, 4);
  header.writeUInt32LE(totalFrames, 8);
  return header;
}
export function encodeSegmentBoundaryFrame(): Buffer {
  const frame = Buffer.alloc(16);
  frame.writeUInt32LE(META_FRAME_MAGIC, 0);
  frame.writeUInt32LE(8, 4);
  frame.writeUInt32LE(SEGMENT_BOUNDARY_MAGIC, 8);
  frame.writeUInt32LE(SEGMENT_BOUNDARY_VERSION, 12);
  return frame;
}
export function encodeSegmentContextFrame(): Buffer {
  const frame = Buffer.alloc(16);
  frame.writeUInt32LE(META_FRAME_MAGIC, 0);
  frame.writeUInt32LE(8, 4);
  frame.writeUInt32LE(SEGMENT_CONTEXT_MAGIC, 8);
  frame.writeUInt32LE(SEGMENT_CONTEXT_VERSION, 12);
  return frame;
}
export function encodeSegmentContextEndFrame(): Buffer {
  const frame = Buffer.alloc(16);
  frame.writeUInt32LE(META_FRAME_MAGIC, 0);
  frame.writeUInt32LE(8, 4);
  frame.writeUInt32LE(SEGMENT_CONTEXT_END_MAGIC, 8);
  frame.writeUInt32LE(SEGMENT_CONTEXT_VERSION, 12);
  return frame;
}
/** Encode an actual clock pair, or an explicitly proven capture-UTC identity mapping. */
export function encodeSessionClockAnchor(frameTimeMs: number, utcTimeMs: number): Buffer {
  if (!Number.isSafeInteger(frameTimeMs) || frameTimeMs < 0 ||
      !Number.isSafeInteger(utcTimeMs) || utcTimeMs < 0 || utcTimeMs > 253_402_300_799_999) {
    throw new RangeError("Invalid session clock anchor");
  }
  const frame = Buffer.alloc(32);
  frame.writeUInt32LE(META_FRAME_MAGIC, 0);
  frame.writeUInt32LE(24, 4);
  frame.writeUInt32LE(SESSION_CLOCK_ANCHOR_MAGIC, 8);
  frame.writeUInt32LE(SESSION_CLOCK_ANCHOR_VERSION, 12);
  frame.writeBigUInt64LE(BigInt(frameTimeMs), 16);
  frame.writeBigUInt64LE(BigInt(utcTimeMs), 24);
  return frame;
}
export function decodeSessionClockAnchorPayload(payload: Buffer): Omit<Extract<SessionCaptureRecord, { kind: "clock-anchor" }>, "offset" | "endOffset"> | null {
  if (payload.length < 4 || payload.readUInt32LE(0) !== SESSION_CLOCK_ANCHOR_MAGIC) return null;
  if (payload.length !== 24) throw new Error("Malformed session clock anchor");
  if (payload.readUInt32LE(4) !== SESSION_CLOCK_ANCHOR_VERSION) throw new Error("Unsupported session clock anchor version");
  const frameTimeMs = payload.readBigUInt64LE(8);
  const utcTimeMs = payload.readBigUInt64LE(16);
  if (frameTimeMs > BigInt(Number.MAX_SAFE_INTEGER) || utcTimeMs > BigInt(Number.MAX_SAFE_INTEGER) ||
      utcTimeMs > 8_640_000_000_000_000n) throw new Error("Invalid session clock anchor");
  return { kind: "clock-anchor", frameTimeMs: Number(frameTimeMs), utcTimeMs: Number(utcTimeMs) };
}
export function encodeSessionMetadataRecord(record: Exclude<SessionCaptureRecord, { kind: "frame" }>): Buffer {
  switch (record.kind) {
    case "clock-anchor": return encodeSessionClockAnchor(record.frameTimeMs, record.utcTimeMs);
    case "segment-boundary": return encodeSegmentBoundaryFrame();
    case "segment-context": return encodeSegmentContextFrame();
    case "segment-context-end": return encodeSegmentContextEndFrame();
    case "parser-bootstrap": return encodeParserBootstrapFrame(record.gameId, record.payload);
    case "acc-broadcast":
    case "acc-broadcast-malformed":
    case "metadata": return record.bytes;
  }
}
export function encodeParserBootstrapFrame(gameId: ParserBootstrapGameId, payload: Uint8Array): Buffer {
  const gameCode = CAPTURE_GAME_IDS.indexOf(gameId) + 1;
  if (gameCode === 0 || payload.byteLength + 12 > MAX_FRAME_LENGTH) throw new RangeError("Invalid parser bootstrap");
  const markerPayloadBytes = 12 + payload.byteLength;
  const output = Buffer.allocUnsafe(8 + markerPayloadBytes);
  output.writeUInt32LE(META_FRAME_MAGIC, 0);
  output.writeUInt32LE(markerPayloadBytes, 4);
  output.writeUInt32LE(PARSER_BOOTSTRAP_MAGIC, 8);
  output.writeUInt32LE(PARSER_BOOTSTRAP_VERSION, 12);
  output.writeUInt32LE(gameCode, 16);
  Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).copy(output, 20);
  return output;
}
export function decodeParserBootstrapPayload(payload: Buffer): ParserBootstrapPayload | null {
  if (payload.length < 4 || payload.readUInt32LE(0) !== PARSER_BOOTSTRAP_MAGIC) return null;
  if (payload.length < 12) throw new Error("Truncated parser bootstrap marker");
  const formatVersion = payload.readUInt32LE(4);
  const gameId = CAPTURE_GAME_IDS[payload.readUInt32LE(8) - 1];
  if (formatVersion !== PARSER_BOOTSTRAP_VERSION || gameId === undefined) {
    throw new Error("Unsupported parser bootstrap marker");
  }
  return { kind: "parser-bootstrap", gameId, formatVersion, payload: payload.subarray(12) };
}
export function encodeSparseCaptureFormatFrame(): Buffer {
  const frame = Buffer.alloc(16);
  frame.writeUInt32LE(META_FRAME_MAGIC, 0);
  frame.writeUInt32LE(8, 4);
  frame.writeUInt32LE(SPARSE_CAPTURE_FORMAT_MAGIC, 8);
  frame.writeUInt32LE(SPARSE_CAPTURE_FORMAT_VERSION, 12);
  return frame;
}
const TIMESTAMPED_LENGTH_FLAG = 0x80000000;
const MAX_FRAME_LENGTH = 16 * 1024 * 1024;
const MAX_SAFE_FRAME_TIME_MS = BigInt(Number.MAX_SAFE_INTEGER);
interface FramePrefix { length: number; prefixBytes: number; frameTimeMs?: number }
export function encodeFrameLength(length: number, frameTimeMs?: number): Buffer {
  if (!Number.isSafeInteger(length) || length < 0 || length > MAX_FRAME_LENGTH) throw new RangeError("Invalid capture frame length");
  if (frameTimeMs === undefined) {
    const prefix = Buffer.allocUnsafe(4);
    prefix.writeUInt32LE(length, 0);
    return prefix;
  }
  if (!Number.isSafeInteger(frameTimeMs) || frameTimeMs < 0) throw new RangeError("Invalid frameTimeMs");
  const prefix = Buffer.allocUnsafe(12);
  prefix.writeUInt32LE((length | TIMESTAMPED_LENGTH_FLAG) >>> 0, 0);
  prefix.writeBigUInt64LE(BigInt(frameTimeMs), 4);
  return prefix;
}
export function readFramePrefix(bytes: Buffer, offset: number): FramePrefix | null {
  if (offset < 0 || offset + 4 > bytes.length) return null;
  const storedLength = bytes.readUInt32LE(offset);
  if (storedLength === META_FRAME_MAGIC) return null;
  const timestamped = (storedLength & TIMESTAMPED_LENGTH_FLAG) !== 0;
  const length = timestamped ? storedLength & ~TIMESTAMPED_LENGTH_FLAG : storedLength;
  const prefixBytes = timestamped ? 12 : 4;
  if (length > MAX_FRAME_LENGTH || offset + prefixBytes > bytes.length) return null;
  if (!timestamped) return { length, prefixBytes };
  const frameTimeMs = bytes.readBigUInt64LE(offset + 4);
  if (frameTimeMs > MAX_SAFE_FRAME_TIME_MS) return null;
  return { length, prefixBytes, frameTimeMs: Number(frameTimeMs) };
}
export function readFrameStreamStart(bytes: Uint8Array): number {
  if (bytes.length < 8) return 0;
  const view = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.readUInt32LE(0) === META_FRAME_MAGIC ? 8 + view.readUInt32LE(4) : 0;
}
function readRecorderFrameStreamStart(bytes: Buffer): number {
  if (bytes.length < 4 || bytes.readUInt32LE(0) !== META_FRAME_MAGIC) return 0;
  if (bytes.length < 8) throw new Error("Truncated session capture record");
  if (bytes.readUInt32LE(4) !== META_FRAME_PAYLOAD_BYTES) return 0;
  if (bytes.length < META_FRAME_BYTES) throw new Error("Truncated session capture record");
  return META_FRAME_BYTES;
}
interface SessionFrameIterationOptions { skipMetaFrames?: boolean; allowEmptyFrames?: boolean; strict?: boolean; }

/** True when capture carries the sparse format marker or a checkpointed delta record. */
export function containsSparseCaptureFrames(bytes: Buffer): boolean {
  let offset = readRecorderFrameStreamStart(bytes);
  while (offset + 4 <= bytes.length) {
    if (bytes.readUInt32LE(offset) === META_FRAME_MAGIC) {
      if (offset + 8 > bytes.length) return false;
      const payloadBytes = bytes.readUInt32LE(offset + 4);
      if (offset + 8 + payloadBytes > bytes.length) return false;
      if (payloadBytes === 8 && bytes.readUInt32LE(offset + 8) === SPARSE_CAPTURE_FORMAT_MAGIC && bytes.readUInt32LE(offset + 12) === SPARSE_CAPTURE_FORMAT_VERSION) return true;
      offset += 8 + payloadBytes;
      continue;
    }
    const prefix = readFramePrefix(bytes, offset);
    if (!prefix || prefix.length === 0) return false;
    const payloadOffset = offset + prefix.prefixBytes;
    if (payloadOffset + prefix.length > bytes.length) return false;
    const payload = bytes.subarray(payloadOffset, payloadOffset + prefix.length);
    if (isLmuSparseFrame(payload) || isKunosSparseFrame(payload) || isGenericSparseFrame(payload)) return true;
    offset = payloadOffset + prefix.length;
  }
  return false;
}

type SegmentMarkerKind = "segment-boundary" | "segment-context" | "segment-context-end";
type FrameRecord = Extract<SessionCaptureRecord, { kind: "frame" }>;

/** Checkpoint and prefix state carried from one capture record to the next. */
class CaptureRecordState {
  pendingPrefixOffset: number | undefined = undefined;
  private previous: Buffer | null = null;
  private sawFrame = false;
  private sawClockAnchor = false;
  private checkpointOffset = -1;
  private checkpointIdentity: string | null = null;
  private checkpointKunosMagic = 0;

  clearCheckpoint(): void {
    this.previous = null;
    this.checkpointOffset = -1;
    this.checkpointIdentity = null;
    this.checkpointKunosMagic = 0;
  }

  enterSegmentMarker(kind: SegmentMarkerKind): void {
    this.pendingPrefixOffset = undefined;
    if (kind !== "segment-context") this.clearCheckpoint();
  }

  enterClockAnchor(): void {
    if (this.sawFrame || this.sawClockAnchor) throw new Error("Invalid or misplaced session clock anchor");
    this.sawClockAnchor = true;
  }

  decodeFrame(payload: Buffer, recordOffset: number): Buffer {
    this.sawFrame = true;
    let frame = payload;
    if (isLmuSparseFrame(payload)) frame = this.decodeLmuDelta(payload, recordOffset);
    else if (isKunosSparseFrame(payload)) frame = this.decodeKunosDelta(payload, recordOffset);
    else if (isGenericSparseFrame(payload)) frame = this.decodeGenericDelta(payload, recordOffset);
    else this.startCheckpoint(payload, recordOffset);
    this.previous = frame;
    return frame;
  }

  private startCheckpoint(payload: Buffer, recordOffset: number): void {
    const lmu = isLmuSourceFrame(payload);
    const magic = lmu ? 0 : kunosSourceMagic(payload);
    this.checkpointKunosMagic = magic;
    this.checkpointIdentity = lmu ? "lmu-v2" : magic ? null : genericFrameIdentity(payload);
    this.checkpointOffset = magic || this.checkpointIdentity ? recordOffset : -1;
  }

  private previousFrameForDelta(payload: Buffer, distanceOffset: number, recordOffset: number): Buffer {
    if (!this.previous || this.checkpointOffset < 0) throw new Error(`Sparse frame at ${recordOffset} has no checkpoint`);
    const backDistance = payload.length >= distanceOffset + 4 ? payload.readUInt32LE(distanceOffset) : 0;
    if (backDistance <= 0 || recordOffset - backDistance !== this.checkpointOffset) throw new Error(`Invalid sparse checkpoint distance at ${recordOffset}`);
    return this.previous;
  }

  private decodeLmuDelta(payload: Buffer, recordOffset: number): Buffer {
    const previous = this.previousFrameForDelta(payload, SPARSE_DISTANCE_OFFSET, recordOffset);
    if (this.checkpointIdentity !== "lmu-v2") throw new Error(`Invalid LMU sparse checkpoint identity at ${recordOffset}`);
    const frame = decodeLmuSparseFrame(payload, previous);
    if (!isLmuSourceFrame(frame)) throw new Error(`Invalid LMU sparse frame at ${recordOffset}`);
    return frame;
  }

  private decodeKunosDelta(payload: Buffer, recordOffset: number): Buffer {
    const previous = this.previousFrameForDelta(payload, SPARSE_DISTANCE_OFFSET, recordOffset);
    const magic = this.checkpointKunosMagic;
    if (magic === 0 || magic !== kunosSourceMagic(previous)) {
      throw new Error(`Invalid Kunos sparse checkpoint identity at ${recordOffset}`);
    }
    const frame = decodeKunosSparseFrame(payload, previous);
    if (kunosSourceMagic(frame) !== magic) throw new Error(`Invalid Kunos sparse frame identity at ${recordOffset}`);
    return frame;
  }

  private decodeGenericDelta(payload: Buffer, recordOffset: number): Buffer {
    const previous = this.previousFrameForDelta(payload, GENERIC_SPARSE_DISTANCE_OFFSET, recordOffset);
    if (!this.checkpointIdentity || genericFrameIdentity(previous) !== this.checkpointIdentity) {
      throw new Error(`Invalid generic sparse checkpoint identity at ${recordOffset}`);
    }
    return decodeGenericSparseFrame(payload, previous);
  }
}

function frameRecord(state: CaptureRecordState, offset: number, endOffset: number, frame: Buffer, frameTimeMs: number | undefined): FrameRecord {
  const record: FrameRecord = { kind: "frame", offset, endOffset, frame };
  if (state.pendingPrefixOffset !== undefined) record.prefixOffset = state.pendingPrefixOffset;
  if (frameTimeMs !== undefined) record.frameTimeMs = frameTimeMs;
  return record;
}

function isAccBroadcastPayload(payload: Buffer): boolean {
  return payload.length !== MARKER_PAYLOAD_BYTES && payload.length >= 4 && payload.readUInt32LE(0) === ACC_BROADCAST_CAPTURE_MAGIC;
}

export function accBroadcastRecord(payload: Buffer, offset: number, endOffset: number, bytes: Buffer): Extract<SessionCaptureRecord, { kind: "acc-broadcast" | "acc-broadcast-malformed" }> {
  try {
    return { kind: "acc-broadcast", offset, endOffset, bytes, batch: decodeAccBroadcastCaptureRecord(payload) };
  } catch (error) {
    return { kind: "acc-broadcast-malformed", offset, endOffset, bytes, reason: error instanceof Error ? error.message : "invalid ACCB record" };
  }
}

export function segmentMarkerKind(payload: Buffer): SegmentMarkerKind | null {
  const magic = payload.readUInt32LE(0);
  const version = payload.readUInt32LE(4);
  if (magic === SEGMENT_BOUNDARY_MAGIC && version === SEGMENT_BOUNDARY_VERSION) return "segment-boundary";
  if (magic === SEGMENT_CONTEXT_MAGIC && version === SEGMENT_CONTEXT_VERSION) return "segment-context";
  if (magic === SEGMENT_CONTEXT_END_MAGIC && version === SEGMENT_CONTEXT_VERSION) return "segment-context-end";
  return null;
}

/** End offset of the META record at `offset`, or -1 when the record is truncated. */
function metaRecordEnd(bytes: Buffer, offset: number): number {
  if (offset + 8 > bytes.length) return -1;
  const endOffset = offset + 8 + bytes.readUInt32LE(offset + 4);
  if (endOffset <= bytes.length) return endOffset;
  if (bytes.length - (offset + 8) >= 4 && bytes.readUInt32LE(offset + 8) === SESSION_CLOCK_ANCHOR_MAGIC) throw new Error("Truncated session clock anchor");
  return -1;
}

/** Applies a META record to `state`; returns its record only when `emit` is set and the marker is meaningful. */
function readMetaRecord(state: CaptureRecordState, bytes: Buffer, offset: number, endOffset: number, emit: boolean, strict: boolean): SessionCaptureRecord | null {
  const payload = bytes.subarray(offset + 8, endOffset);
  const anchor = decodeSessionClockAnchorPayload(payload);
  if (anchor) {
    state.enterClockAnchor();
    return emit ? { ...anchor, offset, endOffset } : null;
  }
  if (isAccBroadcastPayload(payload)) {
    state.pendingPrefixOffset ??= offset;
    return emit ? accBroadcastRecord(payload, offset, endOffset, bytes.subarray(offset, endOffset)) : null;
  }
  if (payload.length === MARKER_PAYLOAD_BYTES) {
    const kind = segmentMarkerKind(payload);
    if (kind) state.enterSegmentMarker(kind);
    else if (strict && !isSparseCaptureFormatPayload(payload)) throw new Error(`Unknown capture segment marker at ${offset}`);
    return kind && emit ? { kind, offset, endOffset } : null;
  }
  return readPlainMetaRecord(state, payload, bytes, offset, endOffset, emit, strict);
}

function readPlainMetaRecord(state: CaptureRecordState, payload: Buffer, bytes: Buffer, offset: number, endOffset: number, emit: boolean, strict: boolean): SessionCaptureRecord | null {
  const bootstrap = decodeParserBootstrapPayload(payload);
  if (bootstrap) {
    state.clearCheckpoint();
    return emit ? { ...bootstrap, offset, endOffset } : null;
  }
  if (payload.length === META_FRAME_PAYLOAD_BYTES) return null;
  if (strict) throw new Error(`Unknown capture metadata at ${offset}`);
  state.pendingPrefixOffset ??= offset;
  return emit ? { kind: "metadata", offset, endOffset, bytes: bytes.subarray(offset, endOffset) } : null;
}

function isCheckpointForDelta(delta: Buffer, checkpoint: Buffer): boolean {
  if (isLmuSparseFrame(delta)) return isLmuSourceFrame(checkpoint);
  if (isKunosSparseFrame(delta)) return kunosSourceMagic(checkpoint) !== 0;
  return genericFrameIdentity(checkpoint) !== null;
}

/** Frame prefix at `offset`, or null when it is invalid or its payload is truncated. */
function readCompleteFramePrefix(bytes: Buffer, offset: number): FramePrefix | null {
  const prefix = readFramePrefix(bytes, offset);
  return prefix && offset + prefix.prefixBytes + prefix.length <= bytes.length ? prefix : null;
}

function framePayloadAt(bytes: Buffer, offset: number): Buffer | null {
  const prefix = readCompleteFramePrefix(bytes, offset);
  if (!prefix) return null;
  const payloadOffset = offset + prefix.prefixBytes;
  return bytes.subarray(payloadOffset, payloadOffset + prefix.length);
}

/** Offset to decode from so that a delta at `requestedOffset` has its checkpoint. */
function decodeStartOffset(bytes: Buffer, requestedOffset: number, streamStart: number): number {
  if (!(requestedOffset > streamStart && requestedOffset + 4 <= bytes.length)) return streamStart;
  const payload = framePayloadAt(bytes, requestedOffset);
  if (!payload) return requestedOffset;
  const generic = isGenericSparseFrame(payload);
  if (!generic && !isLmuSparseFrame(payload) && !isKunosSparseFrame(payload)) return requestedOffset;
  const backDistance = payload.readUInt32LE(generic ? GENERIC_SPARSE_DISTANCE_OFFSET : SPARSE_DISTANCE_OFFSET);
  return requestedOffset - checkedBackDistance(bytes, payload, backDistance, requestedOffset, streamStart);
}

function checkedBackDistance(bytes: Buffer, delta: Buffer, backDistance: number, requestedOffset: number, streamStart: number): number {
  if (backDistance === 0 || backDistance > requestedOffset - streamStart) throw new Error("Invalid sparse checkpoint distance");
  const checkpoint = framePayloadAt(bytes.subarray(0, requestedOffset), requestedOffset - backDistance);
  if (!checkpoint || !isCheckpointForDelta(delta, checkpoint)) throw new Error("Invalid sparse checkpoint distance");
  return backDistance;
}

/**
 * Decode canonical session records. Trailing truncation is ignored by default
 * for backwards-compatible recovery reads; recovery callers SHOULD pass
 * `{ strict: false }` explicitly. Pass `{ strict: true }` when the complete
 * capture boundary must be validated.
 */
export function* iterateSessionCaptureRecords(
  bytes: Buffer,
  requestedOffset = readRecorderFrameStreamStart(bytes),
  options: SessionFrameIterationOptions = {},
): Generator<SessionCaptureRecord> {
  const { strict = false } = options;
  let offset = decodeStartOffset(bytes, requestedOffset, readRecorderFrameStreamStart(bytes));
  const state = new CaptureRecordState();
  while (offset + 4 <= bytes.length) {
    if (bytes.readUInt32LE(offset) === META_FRAME_MAGIC) {
      const endOffset = metaRecordEnd(bytes, offset);
      if (endOffset < 0) break;
      const record = readMetaRecord(state, bytes, offset, endOffset, offset >= requestedOffset, strict);
      if (record) yield record;
      offset = endOffset;
      continue;
    }
    const prefix = readCompleteFramePrefix(bytes, offset);
    if (!prefix) break;
    const payloadOffset = offset + prefix.prefixBytes;
    const endOffset = payloadOffset + prefix.length;
    const frame = state.decodeFrame(bytes.subarray(payloadOffset, endOffset), offset);
    if (offset >= requestedOffset) yield frameRecord(state, offset, endOffset, frame, prefix.frameTimeMs);
    state.pendingPrefixOffset = undefined;
    offset = endOffset;
  }
  if (offset < bytes.length && strict) throw new Error(`Truncated session capture record at ${offset}`);
}

/** Reads exact byte counts from a chunked stream and tracks the stream offset. */
class CaptureStreamReader {
  offset = 0;
  private readonly iterator: AsyncIterator<Uint8Array>;
  private readonly strict: boolean;
  private chunk: Buffer = Buffer.alloc(0);
  private cursor = 0;
  private ended = false;

  constructor(iterator: AsyncIterator<Uint8Array>, strict: boolean) {
    this.iterator = iterator;
    this.strict = strict;
  }

  async take(length: number): Promise<Buffer | null> {
    if (this.chunk.length - this.cursor < length && !this.ended) {
      // Gather until the record fits, then copy once; merging per input chunk is quadratic for large frames.
      const parts = this.cursor < this.chunk.length ? [this.chunk.subarray(this.cursor)] : [];
      let available = this.chunk.length - this.cursor;
      while (available < length) {
        const next = await this.iterator.next();
        if (next.done) { this.ended = true; break; }
        parts.push(Buffer.from(next.value.buffer, next.value.byteOffset, next.value.byteLength));
        available += next.value.byteLength;
      }
      this.chunk = parts.length === 1 ? parts[0]! : Buffer.concat(parts, available);
      this.cursor = 0;
    }
    const remaining = this.chunk.length - this.cursor;
    if (remaining < length) {
      if (this.strict && remaining > 0) throw new Error("Truncated session capture record");
      return null;
    }
    const result = this.chunk.subarray(this.cursor, this.cursor + length);
    this.cursor += length;
    this.offset += length;
    return result;
  }

  /** Gives back bytes of the most recent `take`. */
  untake(length: number): void {
    this.cursor -= length;
    this.offset -= length;
  }
}

function requireBytes(bytes: Buffer | null): Buffer {
  if (!bytes) throw new Error("Truncated session capture record");
  return bytes;
}

function readMetaPayloadSize(bytes: Buffer): number {
  const size = bytes.readUInt32LE(0);
  if (size > MAX_FRAME_LENGTH) throw new Error("Invalid META frame length");
  return size;
}

function isReadableFrameLength(length: number, strict: boolean): boolean {
  if (length <= MAX_FRAME_LENGTH) return true;
  if (strict) throw new Error("Invalid capture frame length");
  return false;
}

function readFrameTimestamp(bytes: Buffer): number {
  const value = bytes.readBigUInt64LE(0);
  if (value > MAX_SAFE_FRAME_TIME_MS) throw new Error("Invalid frame timestamp");
  return Number(value);
}

/** Skips the recorder header; returns the payload size when the stream opens with any other META record. */
async function takeStreamStart(reader: CaptureStreamReader): Promise<number | undefined> {
  const first = await reader.take(4);
  if (!first) return undefined;
  if (first.readUInt32LE(0) !== META_FRAME_MAGIC) {
    reader.untake(4);
    return undefined;
  }
  const size = readMetaPayloadSize(requireBytes(await reader.take(4)));
  if (size !== META_FRAME_PAYLOAD_BYTES) return size;
  requireBytes(await reader.take(size));
  return undefined;
}

function metaRecordBytes(payload: Buffer): Buffer {
  const header = Buffer.allocUnsafe(8);
  header.writeUInt32LE(META_FRAME_MAGIC, 0);
  header.writeUInt32LE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

function isSparseCaptureFormatPayload(payload: Buffer): boolean {
  return payload.readUInt32LE(0) === SPARSE_CAPTURE_FORMAT_MAGIC && payload.readUInt32LE(4) === SPARSE_CAPTURE_FORMAT_VERSION;
}

function readStreamedMarker(state: CaptureRecordState, payload: Buffer, offset: number, endOffset: number, strict: boolean): SessionCaptureRecord | null {
  const kind = segmentMarkerKind(payload);
  if (kind) {
    state.enterSegmentMarker(kind);
    return { kind, offset, endOffset };
  }
  if (strict && !isSparseCaptureFormatPayload(payload)) throw new Error(`Unknown capture segment marker at ${offset}`);
  return null;
}

/** Unlike the buffer reader, lenient streams keep 4-byte metadata. */
function readStreamedMetaRecord(state: CaptureRecordState, payload: Buffer, offset: number, endOffset: number, strict: boolean): SessionCaptureRecord | null {
  const anchor = decodeSessionClockAnchorPayload(payload);
  if (anchor) {
    state.enterClockAnchor();
    return { ...anchor, offset, endOffset };
  }
  if (isAccBroadcastPayload(payload)) {
    state.pendingPrefixOffset ??= offset;
    return accBroadcastRecord(payload, offset, endOffset, metaRecordBytes(payload));
  }
  if (payload.length === MARKER_PAYLOAD_BYTES) return readStreamedMarker(state, payload, offset, endOffset, strict);
  const bootstrap = decodeParserBootstrapPayload(payload);
  if (bootstrap) {
    state.clearCheckpoint();
    return { ...bootstrap, offset, endOffset };
  }
  if (strict) throw new Error(`Unknown capture metadata at ${offset}`);
  state.pendingPrefixOffset ??= offset;
  return { kind: "metadata", offset, endOffset, bytes: metaRecordBytes(payload) };
}
/**
 * Incrementally decodes decompressed session records. Offsets refer to the
 * original decompressed stream, including any META header and marker records.
 */
export async function* iterateSessionCaptureRecordsAsync(
  source: AsyncIterable<Uint8Array>,
  options: { strict?: boolean } = {},
): AsyncGenerator<SessionCaptureRecord, number> {
  const iterator = source[Symbol.asyncIterator]();
  const strict = options.strict ?? true;
  const reader = new CaptureStreamReader(iterator, strict);
  try {
    const state = new CaptureRecordState();
    const leadingMetaSize = await takeStreamStart(reader);
    if (leadingMetaSize !== undefined) {
      const payload = requireBytes(await reader.take(leadingMetaSize));
      const record = readStreamedMetaRecord(state, payload, 0, reader.offset, strict);
      if (record) yield record;
    }
    for (let prefix = await reader.take(4); prefix; prefix = await reader.take(4)) {
      const recordOffset = reader.offset - 4;
      const stored = prefix.readUInt32LE(0);
      if (stored === META_FRAME_MAGIC) {
        const size = readMetaPayloadSize(requireBytes(await reader.take(4)));
        const payload = requireBytes(await reader.take(size));
        const record = readStreamedMetaRecord(state, payload, recordOffset, reader.offset, strict);
        if (record) yield record;
        continue;
      }
      const length = stored & ~TIMESTAMPED_LENGTH_FLAG;
      if (!isReadableFrameLength(length, strict)) return reader.offset;
      const timestamped = (stored & TIMESTAMPED_LENGTH_FLAG) !== 0;
      const frameTimeMs = timestamped ? readFrameTimestamp(requireBytes(await reader.take(8))) : undefined;
      const payload = requireBytes(await reader.take(length));
      const frame = state.decodeFrame(payload, recordOffset);
      yield frameRecord(state, recordOffset, reader.offset, frame, frameTimeMs);
      state.pendingPrefixOffset = undefined;
    }
    return reader.offset;
  } finally {
    await iterator.return?.();
  }
}
export type SessionImportFrame =
  | Buffer
  | typeof SESSION_SEGMENT_BOUNDARY
  | typeof SESSION_SEGMENT_CONTEXT
  | typeof SESSION_SEGMENT_CONTEXT_END
  | ParserBootstrapPayload
  | { kind: "metadata"; bytes: Buffer };
export function* iterateSessionImportFrames(bytes: Buffer): Generator<SessionImportFrame> {
  for (const record of iterateSessionCaptureRecords(bytes)) {
    if (record.kind === "segment-boundary") yield SESSION_SEGMENT_BOUNDARY;
    else if (record.kind === "segment-context") yield SESSION_SEGMENT_CONTEXT;
    else if (record.kind === "segment-context-end") yield SESSION_SEGMENT_CONTEXT_END;
    else if (record.kind === "parser-bootstrap") yield { kind: record.kind, gameId: record.gameId, formatVersion: record.formatVersion, payload: record.payload };
    else if (record.kind === "frame") yield record.frame;
    else if (record.kind !== "clock-anchor") yield { kind: "metadata", bytes: record.kind === "metadata" ? record.bytes : bytes.subarray(record.offset, record.endOffset) };
  }
}
export function* iterateSessionFrameRecords(
  bytes: Buffer,
  offset = readRecorderFrameStreamStart(bytes),
  options?: SessionFrameIterationOptions,
): Generator<Extract<SessionCaptureRecord, { kind: "frame" }>> {
  for (const record of iterateSessionCaptureRecords(bytes, offset, options)) if (record.kind === "frame") yield record;
}
export function* iterateSessionFrames(
  bytes: Buffer,
  offset = readRecorderFrameStreamStart(bytes),
  options?: SessionFrameIterationOptions,
): Generator<Buffer> {
  for (const record of iterateSessionCaptureRecords(bytes, offset, options)) if (record.kind === "frame") yield record.frame;
}
export function sessionFrameAt(bytes: Buffer, offset: number): Buffer | null {
  if (offset < 0 || offset + 4 > bytes.length) return null;
  for (const record of iterateSessionCaptureRecords(bytes, offset)) {
    if (record.kind === "frame" && record.offset === offset) return record.frame;
    if (record.offset > offset) break;
  }
  return null;
}
export function advanceSessionFrames(bytes: Buffer, offset: number, count: number): number {
  let at = offset;
  let advanced = 0;
  while (advanced < count && at + 4 <= bytes.length) {
    if (
      at + 16 <= bytes.length &&
      bytes.readUInt32LE(at) === META_FRAME_MAGIC &&
      bytes.readUInt32LE(at + 4) === 8 &&
      bytes.readUInt32LE(at + 8) === SPARSE_CAPTURE_FORMAT_MAGIC &&
      bytes.readUInt32LE(at + 12) === SPARSE_CAPTURE_FORMAT_VERSION
    ) {
      at += 16;
      continue;
    }
    const prefix = readFramePrefix(bytes, at);
    if (!prefix || prefix.length === 0 || at + prefix.prefixBytes + prefix.length > bytes.length) break;
    at += prefix.prefixBytes + prefix.length;
    advanced++;
  }
  while (
    advanced === count &&
    at + 16 <= bytes.length &&
    bytes.readUInt32LE(at) === META_FRAME_MAGIC &&
    bytes.readUInt32LE(at + 4) === 8 &&
    bytes.readUInt32LE(at + 8) === SPARSE_CAPTURE_FORMAT_MAGIC &&
    bytes.readUInt32LE(at + 12) === SPARSE_CAPTURE_FORMAT_VERSION
  ) at += 16;
  return at;
}
export function isGzip(bytes: Uint8Array): boolean { return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b; }
export function gzipBufferSync(bytes: Buffer): Buffer { return gzipSync(bytes); }
export async function gzipBuffer(bytes: Buffer): Promise<Buffer> { return gzipAsync(bytes); }
export function gunzipBufferSync(
  bytes: Buffer,
  maxOutputLength = MAX_DECOMPRESSED_CAPTURE_BYTES,
): Buffer {
  return gunzipSync(bytes, { maxOutputLength });
}
export async function gunzipBuffer(
  bytes: Buffer,
  maxOutputLength = MAX_DECOMPRESSED_CAPTURE_BYTES,
): Promise<Buffer> {
  return gunzipAsync(bytes, { maxOutputLength });
}
export function decompressIfGzipSync(
  bytes: Buffer,
  maxOutputLength = MAX_DECOMPRESSED_CAPTURE_BYTES,
): Buffer {
  return isGzip(bytes) ? gunzipBufferSync(bytes, maxOutputLength) : bytes;
}
