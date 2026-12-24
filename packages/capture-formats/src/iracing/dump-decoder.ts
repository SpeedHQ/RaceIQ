import {
  IRACING_RAW_MAX_PAYLOAD,
  IRACING_RAW_TIME_PREFIX_SIZE,
  isIRacingRawRecordType,
  type IRacingRawRecord,
} from "./raw-dump";
import { IRACING_MAX_SOURCE_FRAME_SIZE } from "./source-frame";

export const IRACING_DUMP_MAGIC = Buffer.from("IRIQDMP\0", "ascii");
/** v3 adds raw SDK records beside the processed frames; v2 holds processed frames only. */
export const IRACING_DUMP_VERSION = 3;
export const IRACING_DUMP_LEGACY_VERSION = 2;
export const IRACING_DUMP_HEADER_SIZE = 16;
export const IRACING_DUMP_FRAME_HEADER_SIZE = 5;
export const IRACING_DUMP_SOURCE_FRAME_TYPE = 0;

function hasSupportedHeader(data: Buffer): boolean {
  if (
    data.length < IRACING_DUMP_HEADER_SIZE ||
    !data.subarray(0, IRACING_DUMP_MAGIC.length).equals(IRACING_DUMP_MAGIC)
  ) {
    return false;
  }
  const version = data.readUInt32LE(8);
  return version === IRACING_DUMP_VERSION || version === IRACING_DUMP_LEGACY_VERSION;
}

function isMalformedRecord(isRaw: boolean, type: number, size: number, end: number, dataLength: number): boolean {
  if (isRaw) return size > IRACING_RAW_MAX_PAYLOAD || end > dataLength;
  return (
    type !== IRACING_DUMP_SOURCE_FRAME_TYPE ||
    size === 0 ||
    size > IRACING_MAX_SOURCE_FRAME_SIZE ||
    end > dataLength
  );
}

/**
 * Decode processed iRacing source frames from dump-mode bytes, skipping raw SDK
 * records. A zero frame count means interrupted capture.
 */
export function readIRacingFramesFromBuffer(data: Buffer, limit?: number): Buffer[] {
  if (!hasSupportedHeader(data)) return [];

  const declaredFrameCount = data.readUInt32LE(12);
  const maxFrames = declaredFrameCount === 0 ? Number.MAX_SAFE_INTEGER : declaredFrameCount;
  const hasRawRecords = data.readUInt32LE(8) === IRACING_DUMP_VERSION;
  const frames: Buffer[] = [];
  let offset = IRACING_DUMP_HEADER_SIZE;

  while (frames.length < maxFrames && offset + IRACING_DUMP_FRAME_HEADER_SIZE <= data.length) {
    const frameType = data.readUInt8(offset);
    const frameSize = data.readUInt32LE(offset + 1);
    offset += IRACING_DUMP_FRAME_HEADER_SIZE;
    const end = offset + frameSize;
    const isRaw = hasRawRecords && isIRacingRawRecordType(frameType);
    if (isMalformedRecord(isRaw, frameType, frameSize, end, data.length)) break;
    const start = offset;
    offset = end;
    if (isRaw) continue;
    frames.push(Buffer.from(data.subarray(start, end)));
    if (limit !== undefined && frames.length >= limit) break;
  }

  return frames;
}

/** Raw SDK records (header, variable headers, session info, rows) of a v3 dump; none for v2. */
export function* iterateIRacingRawRecords(data: Buffer): Generator<IRacingRawRecord> {
  if (!hasSupportedHeader(data) || data.readUInt32LE(8) !== IRACING_DUMP_VERSION) return;
  let offset = IRACING_DUMP_HEADER_SIZE;
  while (offset + IRACING_DUMP_FRAME_HEADER_SIZE <= data.length) {
    const type = data.readUInt8(offset);
    const size = data.readUInt32LE(offset + 1);
    offset += IRACING_DUMP_FRAME_HEADER_SIZE;
    const limit = isIRacingRawRecordType(type) ? IRACING_RAW_MAX_PAYLOAD : IRACING_MAX_SOURCE_FRAME_SIZE;
    if (size === 0 || size > limit || offset + size > data.length) return;
    if (isIRacingRawRecordType(type)) {
      if (size < IRACING_RAW_TIME_PREFIX_SIZE) return;
      yield {
        type,
        wallMs: data.readDoubleLE(offset),
        monoMs: data.readDoubleLE(offset + 8),
        body: data.subarray(offset + IRACING_RAW_TIME_PREFIX_SIZE, offset + size),
      };
    } else if (type !== IRACING_DUMP_SOURCE_FRAME_TYPE) {
      return;
    }
    offset += size;
  }
}
