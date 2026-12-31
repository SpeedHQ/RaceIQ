import { setImmediate as yieldToWorker } from "node:timers/promises";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { isF1NativePacket } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { ACEVO_PACKED_MAGIC, unpackTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import {
  META_FRAME_MAGIC,
  SEGMENT_BOUNDARY_MAGIC, SEGMENT_BOUNDARY_VERSION,
  SEGMENT_CONTEXT_MAGIC, SEGMENT_CONTEXT_VERSION, SEGMENT_CONTEXT_END_MAGIC,
  decodeSessionClockAnchorPayload, encodeSessionClockAnchor,
  encodeFrameLength, encodeMetaFrame, readFramePrefix,
  type SessionCaptureRecord,
} from "@raceiq/capture-formats/session/framing";
import { MAX_ONLINE_UPLOAD_BYTES } from "@raceiq/online/server/payload";
import { isWholeLapSelf, type GameIdentityBinding } from "@raceiq/shared/driver-attribution";
import { NativeAttributionTracker, getNativeSourceClock, nativeDriverBindings } from "@raceiq/game-sdk/lap-detection/native-attribution";

const MAX_ONLINE_CAPTURE_BYTES = 512 * 1024 * 1024;
const MAX_ONLINE_CAPTURE_FRAMES = 1_000_000;
const MAX_RECORD_BYTES = 16 * 1024 * 1024;
/** F1 needs the last packet of every kind before the lap. */
const MAX_CONTEXT_FRAMES = 16;

export type OnlineRecordingErrorCode =
  | "unsupported_recording_format"
  | "recording_too_large" | "recording_not_ready" | "driver_identity_required"
  | "mixed_driver_lap" | "activity_identity_ambiguous" | "activity_owner_conflict"
  | "lap_identity_conflict" | "ineligible_lap" | "mode_not_allowed";

/** Only stable public reasons leave the worker; source paths/parser exceptions do not. */
export class OnlineRecordingError extends Error {
  readonly code: OnlineRecordingErrorCode;
  constructor(code: OnlineRecordingErrorCode) {
    super(code);
    this.code = code;
    this.name = "OnlineRecordingError";
  }
}

function assertNativeOnlineFrame(frame: Buffer): void {
  if (isF1NativePacket(frame)) return;
  const triplet = frame.length >= 24 && frame.readUInt32LE(0) === ACEVO_PACKED_MAGIC ? unpackTriplet(frame) : null;
  if (!triplet || !triplet.physics.length || !triplet.graphics.length || !triplet.staticData.length ||
      24 + triplet.physics.length + triplet.graphics.length + triplet.staticData.length !== frame.length) {
    throw new OnlineRecordingError("unsupported_recording_format");
  }
}

/** Web compression disallows shared BufferSource views; ordinary capture chunks borrow bytes. */
function compressionChunk(bytes: Uint8Array, offset: number): Uint8Array<ArrayBuffer> {
  const length = Math.min(256 * 1024, bytes.length - offset);
  const buffer = bytes.buffer;
  return buffer instanceof ArrayBuffer
    ? new Uint8Array(buffer, bytes.byteOffset + offset, length)
    : new Uint8Array(bytes.subarray(offset, offset + length));
}

type CanonicalFrame = { frame: Buffer; frameTimeMs?: number };

type CaptureProgress = { frames: number; contextFrames: number; isInContext: boolean; hasContext: boolean; isAnchored: boolean };

function newCaptureProgress(): CaptureProgress {
  return { frames: 0, contextFrames: 0, isInContext: false, hasContext: false, isAnchored: false };
}

function assertCaptureHeader(bytes: Buffer): void {
  if (bytes.length < 12 || bytes.length > MAX_ONLINE_CAPTURE_BYTES ||
      bytes.readUInt32LE(0) !== META_FRAME_MAGIC || bytes.readUInt32LE(4) !== 4) {
    throw new OnlineRecordingError("unsupported_recording_format");
  }
}

function readMetaPayload(bytes: Buffer, offset: number): Buffer {
  if (offset + 8 > bytes.length) throw new OnlineRecordingError("unsupported_recording_format");
  const length = bytes.readUInt32LE(offset + 4);
  if (length > MAX_RECORD_BYTES || length < 8 || offset + 8 + length > bytes.length) {
    throw new OnlineRecordingError("unsupported_recording_format");
  }
  return bytes.subarray(offset + 8, offset + 8 + length);
}

function acceptSegmentMarker(payload: Buffer, progress: CaptureProgress): void {
  if (payload.length !== 8) throw new OnlineRecordingError("unsupported_recording_format");
  const magic = payload.readUInt32LE(0), version = payload.readUInt32LE(4);
  const { frames, isInContext, hasContext } = progress;
  if (magic === SEGMENT_CONTEXT_MAGIC && version === SEGMENT_CONTEXT_VERSION && !isInContext && !hasContext && frames === 0) {
    progress.isInContext = true;
    progress.hasContext = true;
  }
  else if (magic === SEGMENT_CONTEXT_END_MAGIC && version === SEGMENT_CONTEXT_VERSION && isInContext) progress.isInContext = false;
  else if (magic !== SEGMENT_BOUNDARY_MAGIC || version !== SEGMENT_BOUNDARY_VERSION || isInContext || frames > 0) {
    throw new OnlineRecordingError("unsupported_recording_format");
  }
}

function acceptMetaPayload(payload: Buffer, progress: CaptureProgress): void {
  if (!decodeSessionClockAnchorPayload(payload)) return acceptSegmentMarker(payload, progress);
  if (progress.isAnchored || progress.frames > 0) throw new OnlineRecordingError("unsupported_recording_format");
  progress.isAnchored = true;
}

function readNativeFrame(bytes: Buffer, offset: number): CanonicalFrame & { endOffset: number } {
  const prefix = readFramePrefix(bytes, offset);
  if (!prefix || !prefix.length || prefix.length > MAX_RECORD_BYTES ||
      offset + prefix.prefixBytes + prefix.length > bytes.length) {
    throw new OnlineRecordingError("unsupported_recording_format");
  }
  const endOffset = offset + prefix.prefixBytes + prefix.length;
  const frame = bytes.subarray(offset + prefix.prefixBytes, endOffset);
  assertNativeOnlineFrame(frame);
  return { frame, frameTimeMs: prefix.frameTimeMs, endOffset };
}

function countFrame(progress: CaptureProgress): void {
  if (progress.isInContext && ++progress.contextFrames > MAX_CONTEXT_FRAMES) throw new OnlineRecordingError("unsupported_recording_format");
  if (++progress.frames > MAX_ONLINE_CAPTURE_FRAMES) throw new OnlineRecordingError("recording_too_large");
}

/** Deliberately accepts only expanded native frames and the documented metadata grammar. */
async function* canonicalFrames(bytes: Buffer): AsyncGenerator<CanonicalFrame> {
  assertCaptureHeader(bytes);
  const progress = newCaptureProgress();
  let offset = 12;
  let lastYieldOffset = 12;
  let recordsSinceYield = 0;
  while (offset < bytes.length) {
    if (offset + 4 > bytes.length) throw new OnlineRecordingError("unsupported_recording_format");
    if (bytes.readUInt32LE(offset) === META_FRAME_MAGIC) {
      const payload = readMetaPayload(bytes, offset);
      acceptMetaPayload(payload, progress);
      offset += 8 + payload.length;
    } else {
      const native = readNativeFrame(bytes, offset);
      countFrame(progress);
      offset = native.endOffset;
      yield native;
    }
    if (++recordsSinceYield >= 256 || offset - lastYieldOffset >= 1024 * 1024) {
      recordsSinceYield = 0;
      lastYieldOffset = offset;
      await yieldToWorker();
    }
  }
  if (progress.isInContext || !progress.frames || progress.frames !== bytes.readUInt32LE(8)) {
    throw new OnlineRecordingError("unsupported_recording_format");
  }
}

function encodeSegmentMarker(magic: number): Buffer {
  const marker = Buffer.alloc(16);
  marker.writeUInt32LE(META_FRAME_MAGIC, 0); marker.writeUInt32LE(8, 4);
  marker.writeUInt32LE(magic, 8); marker.writeUInt32LE(1, 12);
  return marker;
}

function encodeOnlineMarker(record: Exclude<SessionCaptureRecord, { kind: "frame" }>, progress: CaptureProgress): Buffer {
  switch (record.kind) {
    case "clock-anchor":
      if (progress.isAnchored || progress.frames > 0) throw new OnlineRecordingError("unsupported_recording_format");
      progress.isAnchored = true;
      return encodeSessionClockAnchor(record.frameTimeMs, record.utcTimeMs);
    case "segment-context": return encodeSegmentMarker(SEGMENT_CONTEXT_MAGIC);
    case "segment-context-end": return encodeSegmentMarker(SEGMENT_CONTEXT_END_MAGIC);
    case "segment-boundary": return encodeSegmentMarker(SEGMENT_BOUNDARY_MAGIC);
    default: throw new OnlineRecordingError("unsupported_recording_format");
  }
}

/** Called only inside the dedicated Online worker, on the resolved lap artifact. */
export async function encodeNativeOnlineRecording(
  records: AsyncIterable<SessionCaptureRecord>,
): Promise<Buffer> {
  const parts: Buffer[] = [encodeMetaFrame()];
  const progress = newCaptureProgress();
  let bytes = 12, batchBytes = 0, inputRecords = 0;
  for await (const record of records) {
    if (++inputRecords % 256 === 0) await yieldToWorker();
    if (record.kind === "frame") {
      assertNativeOnlineFrame(record.frame);
      countFrame(progress);
      const prefix = encodeFrameLength(record.frame.length, record.frameTimeMs);
      bytes += prefix.length + record.frame.length;
      batchBytes += prefix.length + record.frame.length;
      parts.push(prefix, record.frame);
    } else {
      const marker = encodeOnlineMarker(record, progress);
      bytes += marker.length;
      batchBytes += marker.length;
      parts.push(marker);
    }
    if (bytes > MAX_ONLINE_CAPTURE_BYTES) throw new OnlineRecordingError("recording_too_large");
    if (batchBytes >= 1024 * 1024 || progress.frames % 256 === 0) {
      batchBytes = 0;
      await yieldToWorker();
    }
  }
  if (!progress.frames) throw new OnlineRecordingError("unsupported_recording_format");
  parts[0] = encodeMetaFrame(progress.frames);
  return Buffer.concat(parts, bytes);
}

/** Compression streams in bounded chunks; expanded bytes never leave the Online worker. */
export async function compressNativeOnlineRecording(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  if (!bytes.length || bytes.length > MAX_ONLINE_CAPTURE_BYTES) throw new OnlineRecordingError("recording_too_large");
  let sourceOffset = 0;
  const stream = new ReadableStream<BufferSource>({
    pull(controller) {
      if (sourceOffset >= bytes.length) { controller.close(); return; }
      controller.enqueue(compressionChunk(bytes, sourceOffset));
      sourceOffset += 256 * 1024;
    },
  }).pipeThrough(new CompressionStream("gzip"));
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      length += item.value.length;
      if (length > MAX_ONLINE_UPLOAD_BYTES) throw new OnlineRecordingError("recording_too_large");
      parts.push(item.value);
      await yieldToWorker();
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

interface NativeOnlineDriverContext {
  trackId: string;
  carId: string;
  sourceClockDomain: string;
  sourceLapStartMs: number;
  sourceLapEndMs: number;
  capturedBinding: GameIdentityBinding;
}

/** Replays real native source; portable Self declarations and restored caches are not actor proof. */
export async function assertNativeOnlineDriver(bytes: Buffer, context: NativeOnlineDriverContext): Promise<void> {
  const { gameId } = context.capturedBinding;
  const game = getServerGame(gameId);
  const state = game.createParserState();
  const bindings = nativeDriverBindings([context.capturedBinding]);
  if (bindings.length !== 1) throw new OnlineRecordingError("driver_identity_required");
  const tracker = new NativeAttributionTracker();
  let ownedPackets = 0;
  for await (const { frame, frameTimeMs } of canonicalFrames(bytes)) {
    const packet = game.tryParse(frame, state, frameTimeMs);
    if (!packet) continue;
    tracker.observe(packet, bindings, frameTimeMs);
    const clock = getNativeSourceClock(packet, frameTimeMs);
    if (clock?.domain !== context.sourceClockDomain || clock.atMs < context.sourceLapStartMs || clock.atMs >= context.sourceLapEndMs) continue;
    if (packet.gameId !== gameId || packet.carId !== context.carId || packet.trackId !== context.trackId) {
      throw new OnlineRecordingError("lap_identity_conflict");
    }
    ownedPackets++;
  }
  if (!ownedPackets || !isWholeLapSelf(tracker.stints, context.sourceLapStartMs, context.sourceLapEndMs, context.sourceClockDomain)) {
    throw new OnlineRecordingError("driver_identity_required");
  }
}
