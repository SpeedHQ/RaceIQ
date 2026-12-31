import { ACC_BROADCAST_CAPTURE_MAGIC, decodeAccBroadcastCaptureRecord } from "@raceiq/capture-formats/acc/broadcast-capture";
import {
  decodeParserBootstrapPayload,
  decodeSessionClockAnchorPayload,
  META_FRAME_MAGIC,
  readFramePrefix,
  SEGMENT_BOUNDARY_MAGIC,
  SEGMENT_BOUNDARY_VERSION,
  SEGMENT_CONTEXT_END_MAGIC,
  SEGMENT_CONTEXT_MAGIC,
  SEGMENT_CONTEXT_VERSION,
  SPARSE_CAPTURE_FORMAT_MAGIC,
  SPARSE_CAPTURE_FORMAT_VERSION,
  type SessionCaptureRecord,
} from "@raceiq/capture-formats/session/framing";
import { decodeGenericSparseFrame, genericFrameIdentity, isGenericSparseFrame } from "@raceiq/capture-formats/session/generic-sparse";
import { decodeKunosSparseFrame, isKunosSparseFrame, kunosSourceMagic } from "@raceiq/capture-formats/session/kunos-sparse";
import { decodeLmuSparseFrame, isLmuSparseFrame, lmuSparseSourceIdentity } from "@raceiq/capture-formats/session/lmu-sparse";
import { countSourceFrameScanned } from "./test-instrumentation";

const MAX_CAPTURE_RECORD_BYTES = 16 * 1024 * 1024;
export function assertCaptureRecordLength(length: number): void {
  if (length > MAX_CAPTURE_RECORD_BYTES) {
    throw new Error(`Capture record length ${length} exceeds 16 MiB limit`);
  }
}

function compatibleLmuCheckpointIdentity(frame: Buffer): string | null {
  const identity = lmuSparseSourceIdentity(frame);
  return identity === "lmu-source-2" || identity === "lmu-source-3" ? "lmu-native" : identity;
}

function isCaptureHeader(offset: number, payloadLength: number): boolean {
  return offset === 0 && payloadLength === 4;
}

function segmentMarkerKind(magic: number | null, version: number): "segment-boundary" | "segment-context" | "segment-context-end" | null {
  if (magic === SEGMENT_BOUNDARY_MAGIC && version === SEGMENT_BOUNDARY_VERSION) return "segment-boundary";
  if (version !== SEGMENT_CONTEXT_VERSION) return null;
  if (magic === SEGMENT_CONTEXT_MAGIC) return "segment-context";
  return magic === SEGMENT_CONTEXT_END_MAGIC ? "segment-context-end" : null;
}

function decodeAccBroadcastRecord(bytes: Buffer, payload: Buffer, offset: number, endOffset: number): SessionCaptureRecord {
  try {
    return { kind: "acc-broadcast", offset, endOffset, bytes, batch: decodeAccBroadcastCaptureRecord(payload) };
  } catch (error) {
    return { kind: "acc-broadcast-malformed", offset, endOffset, bytes, reason: error instanceof Error ? error.message : "invalid ACCB record" };
  }
}

/** Returns null for format markers, which do not change native frame or opponent-source state. */
function decodeMetadataRecord(pending: Buffer, byteLength: number, offset: number): SessionCaptureRecord | null {
  const payload = pending.subarray(8, byteLength);
  const endOffset = offset + byteLength;
  const anchor = decodeSessionClockAnchorPayload(payload);
  if (anchor) return { ...anchor, offset, endOffset };
  const magic = payload.length >= 4 ? payload.readUInt32LE(0) : null;
  if (magic === ACC_BROADCAST_CAPTURE_MAGIC) return decodeAccBroadcastRecord(pending.subarray(0, byteLength), payload, offset, endOffset);
  if (payload.length === 8) {
    const version = payload.readUInt32LE(4);
    if (magic === SPARSE_CAPTURE_FORMAT_MAGIC && version === SPARSE_CAPTURE_FORMAT_VERSION) return null;
    const kind = segmentMarkerKind(magic, version);
    if (kind) return { kind, offset, endOffset };
  }
  const bootstrap = decodeParserBootstrapPayload(payload);
  return bootstrap
    ? { ...bootstrap, offset, endOffset }
    : { kind: "metadata", offset, endOffset, bytes: pending.subarray(0, byteLength) };
}

/** Rebuilds full frames from checkpoints and the sparse deltas that follow them. */
class SparseFrameChain {
  private previous: Buffer | null = null;
  private checkpointOffset = -1;
  private checkpointIdentity: string | null = null;
  private skipped = 0;
  private readonly skipFrames: number;
  // Skipped deltas since the last decoded frame, replayed only when a later frame needs the chain.
  private readonly deferred: { payload: Buffer; frameOffset: number }[] = [];

  constructor(skipFrames: number) {
    this.skipFrames = skipFrames;
  }

  reset(): void {
    this.previous = null;
    this.deferred.length = 0;
    this.checkpointOffset = -1;
    this.checkpointIdentity = null;
  }

  /** Returns null while leading frames are skipped. */
  accept(payload: Buffer, frameOffset: number): Buffer | null {
    const skip = this.skipped < this.skipFrames;
    if (skip) this.skipped++;
    const genericDelta = isGenericSparseFrame(payload);
    if (!genericDelta && !isLmuSparseFrame(payload) && !isKunosSparseFrame(payload)) {
      this.startCheckpoint(payload, frameOffset);
      return skip ? null : payload;
    }
    this.assertFollowsCheckpoint(payload, frameOffset, genericDelta);
    if (skip) {
      this.deferred.push({ payload, frameOffset });
      return null;
    }
    for (const entry of this.deferred) this.previous = this.decodeDelta(entry.payload, entry.frameOffset);
    this.deferred.length = 0;
    this.previous = this.decodeDelta(payload, frameOffset);
    return this.previous;
  }

  private startCheckpoint(frame: Buffer, frameOffset: number): void {
    this.deferred.length = 0;
    const lmuIdentity = compatibleLmuCheckpointIdentity(frame);
    const magic = kunosSourceMagic(frame);
    this.checkpointIdentity = lmuIdentity ?? (magic ? `kunos-${magic}` : genericFrameIdentity(frame));
    this.checkpointOffset = this.checkpointIdentity ? frameOffset : -1;
    this.previous = frame;
  }

  private assertFollowsCheckpoint(payload: Buffer, frameOffset: number, genericDelta: boolean): void {
    const distanceOffset = genericDelta ? 5 : 4;
    const backDistance = payload.length >= distanceOffset + 4 ? payload.readUInt32LE(distanceOffset) : 0;
    if (!this.previous || this.checkpointOffset < 0 || backDistance <= 0 ||
        backDistance !== frameOffset - this.checkpointOffset) {
      throw new Error(`Invalid sparse checkpoint at ${frameOffset}`);
    }
  }

  private decodeDelta(payload: Buffer, frameOffset: number): Buffer {
    const previous = this.previous;
    if (!previous) throw new Error(`Invalid sparse checkpoint at ${frameOffset}`);
    if (isLmuSparseFrame(payload)) return this.decodeLmuDelta(payload, previous, frameOffset);
    if (!isGenericSparseFrame(payload)) return this.decodeKunosDelta(payload, previous, frameOffset);
    if (!this.checkpointIdentity || genericFrameIdentity(previous) !== this.checkpointIdentity) {
      throw new Error(`Invalid generic sparse checkpoint identity at ${frameOffset}`);
    }
    return decodeGenericSparseFrame(payload, previous);
  }

  private decodeLmuDelta(payload: Buffer, previous: Buffer, frameOffset: number): Buffer {
    if (this.checkpointIdentity !== compatibleLmuCheckpointIdentity(previous)) throw new Error(`Invalid LMU sparse checkpoint identity at ${frameOffset}`);
    const frame = decodeLmuSparseFrame(payload, previous);
    const identity = compatibleLmuCheckpointIdentity(frame);
    if (identity === null || identity !== this.checkpointIdentity) throw new Error(`Invalid LMU sparse frame at ${frameOffset}`);
    return frame;
  }

  private decodeKunosDelta(payload: Buffer, previous: Buffer, frameOffset: number): Buffer {
    const identity = this.checkpointIdentity;
    if (!identity?.startsWith("kunos-") || Number(identity.slice(6)) !== kunosSourceMagic(previous)) {
      throw new Error(`Invalid Kunos sparse checkpoint identity at ${frameOffset}`);
    }
    const frame = decodeKunosSparseFrame(payload, previous);
    if (kunosSourceMagic(frame) !== Number(identity.slice(6))) {
      throw new Error(`Invalid Kunos sparse frame identity at ${frameOffset}`);
    }
    return frame;
  }
}

interface CaptureRecordParserOptions {
  strict?: boolean;
  skipFrames?: number;
  countScannedFrames?: boolean;
}

/** Splits decompressed capture bytes into records. Read methods return undefined when a record needs more bytes, null when one yields nothing. */
export class CaptureRecordParser {
  private pending: Buffer = Buffer.alloc(0);
  private offset = 0;
  private sawFrame = false;
  private sawClockAnchor = false;
  private initialized = false;
  private prefixOffset: number | undefined = undefined;
  private unknownMetadataOffset = -1;
  private readonly chain: SparseFrameChain;
  private readonly strict: boolean;
  private readonly countScannedFrames: boolean;

  constructor(options: CaptureRecordParserOptions) {
    this.chain = new SparseFrameChain(options.skipFrames ?? 0);
    this.strict = options.strict ?? false;
    this.countScannedFrames = options.countScannedFrames !== false;
  }

  append(bytes: Uint8Array): void {
    this.pending = this.pending.length === 0 ? Buffer.from(bytes) : Buffer.concat([this.pending, bytes]);
  }

  next(): SessionCaptureRecord | undefined {
    // Unknown metadata is reported to the caller before it fails the capture.
    if (this.unknownMetadataOffset >= 0) throw new Error(`Unknown capture metadata at ${this.unknownMetadataOffset}`);
    if (!this.initialized && !this.readHeader()) return undefined;
    while (this.pending.length >= 4) {
      const lengthField = this.pending.readUInt32LE(0);
      const record = lengthField === META_FRAME_MAGIC ? this.readMetadata() : this.readFrame(lengthField);
      if (record !== null) return record;
    }
    return undefined;
  }

  finish(): void {
    if (this.strict && (!this.initialized || this.pending.length !== 0)) throw new Error(`Truncated capture record at ${this.offset}`);
  }

  /** Returns false until the header has arrived completely. */
  private readHeader(): boolean {
    if (this.pending.length < 8) return false;
    if (this.pending.readUInt32LE(0) === META_FRAME_MAGIC) {
      const payloadLength = this.pending.readUInt32LE(4);
      if (this.strict && payloadLength !== 4) throw new Error("Invalid canonical capture header");
      assertCaptureRecordLength(payloadLength);
      if (this.pending.length < 8 + payloadLength) return false;
      this.pending = this.pending.subarray(8 + payloadLength);
      this.offset = 8 + payloadLength;
    }
    this.initialized = true;
    return true;
  }

  private readMetadata(): SessionCaptureRecord | null | undefined {
    const { pending, offset } = this;
    if (pending.length < 8) return undefined;
    const payloadLength = pending.readUInt32LE(4);
    assertCaptureRecordLength(payloadLength);
    const byteLength = 8 + payloadLength;
    if (pending.length < byteLength) return undefined;
    const record = decodeMetadataRecord(pending, byteLength, offset);
    this.pending = pending.subarray(byteLength);
    this.offset = offset + byteLength;
    if (record) this.trackMetadata(record.kind, payloadLength, offset);
    return record;
  }

  private trackMetadata(kind: SessionCaptureRecord["kind"], payloadLength: number, offset: number): void {
    switch (kind) {
      case "clock-anchor":
        if (this.sawFrame || this.sawClockAnchor) throw new Error("Invalid or misplaced session clock anchor");
        this.sawClockAnchor = true;
        break;
      case "segment-boundary":
      case "segment-context-end":
        this.chain.reset();
        this.prefixOffset = undefined;
        break;
      case "segment-context":
        this.prefixOffset = undefined;
        break;
      case "parser-bootstrap":
        this.chain.reset();
        break;
      default:
        this.prefixOffset ??= offset;
        if (this.strict && kind === "metadata" && !isCaptureHeader(offset, payloadLength)) this.unknownMetadataOffset = offset;
    }
  }

  private readFrame(lengthField: number): SessionCaptureRecord | null | undefined {
    const { pending, offset } = this;
    assertCaptureRecordLength(lengthField & 0x7fffffff);
    if ((lengthField & 0x80000000) !== 0 && pending.length < 12) return undefined;
    const prefix = readFramePrefix(pending, 0);
    if (!prefix) {
      if (this.strict) throw new Error(`Invalid capture frame prefix at ${offset}`);
      return undefined;
    }
    const byteLength = prefix.prefixBytes + prefix.length;
    if (pending.length < byteLength) return undefined;
    this.pending = pending.subarray(byteLength);
    this.offset = offset + byteLength;
    this.sawFrame = true;
    const frame = this.chain.accept(pending.subarray(prefix.prefixBytes, byteLength), offset);
    const prefixOffset = this.prefixOffset;
    this.prefixOffset = undefined;
    return frame && this.frameRecord(frame, offset, prefixOffset, prefix.frameTimeMs);
  }

  private frameRecord(frame: Buffer, offset: number, prefixOffset: number | undefined, frameTimeMs: number | undefined): SessionCaptureRecord {
    if (this.countScannedFrames) countSourceFrameScanned();
    const record: Extract<SessionCaptureRecord, { kind: "frame" }> = { kind: "frame", offset, endOffset: this.offset, frame };
    if (prefixOffset !== undefined) record.prefixOffset = prefixOffset;
    if (frameTimeMs !== undefined) record.frameTimeMs = frameTimeMs;
    return record;
  }
}
