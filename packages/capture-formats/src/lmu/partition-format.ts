import {
  LMU_MAX_VEHICLES, LMU_SCORING_VEHICLES_OFFSET, LMU_SCORING_VEHICLE_SIZE,
  LMU_SHARED_MEMORY_SIZE, LMU_TELEMETRY_HEADER_OFFSET, LMU_TELEMETRY_INFO_OFFSET, LMU_TELEMETRY_INFO_SIZE,
} from "./layout";

export const SOURCE_MAGIC = Buffer.from("RQLMUSF\0", "ascii");
export const LMU_COMPANION_MAGIC = Buffer.from("RQLMUCP\0", "ascii");
export const LMU_PARTITION_SCHEMA_VERSION = 5;
export const HEADER = 28;
export const PRIMARY_HEADER = 56;
export const COMPANION_HEADER = 80;
/**
 * Companion digests guard corruption and mispairing, not forgery, so v2 uses XXH3-64 (little-endian, rest zero)
 * where v1 used SHA-256: bytes 16..48 hold the primary's digest (the pair key), bytes 48..80 the restored frame's.
 */
export const COMPANION_VERSION = 2;
/** Companion version of recordings and archives written before v2; they stay readable. */
export const LMU_COMPANION_SHA256_VERSION = 1;
export const NATIVE_END = HEADER + LMU_SHARED_MEMORY_SIZE;
export const MAX_FRAME = 16 * 1024 * 1024;
export const ABSENT = 0xffffffff;
export type Range = { start: number; end: number };
export type StoredRange = Range & { bytes: Buffer };
export interface Primary {
  originalLength: number;
  originalVersion: 2 | 3;
  telemetryOffset: number;
  scoringOffset: number;
  contextOffset: number;
  contextLength: number;
  projectedLength: number;
  ranges: StoredRange[];
}

function fail(): never { throw new Error("Invalid LMU source partition"); }

export function readRanges(frame: Buffer, header: number, count: number, originalLength: number): StoredRange[] {
  if (count > 32 || header + count * 8 > frame.length) fail();
  let cursor = header + count * 8;
  let previousEnd = HEADER;
  const result: StoredRange[] = [];
  for (let index = 0; index < count; index++) {
    const descriptor = header + index * 8;
    const start = frame.readUInt32LE(descriptor);
    const length = frame.readUInt32LE(descriptor + 4);
    const end = start + length;
    if (!length || start < previousEnd || end > originalLength || cursor + length > frame.length) fail();
    result.push({ start, end, bytes: frame.subarray(cursor, cursor + length) });
    previousEnd = end;
    cursor += length;
  }
  if (cursor !== frame.length) fail();
  return result;
}

export function sourceSlice(ranges: readonly StoredRange[], start: number, length: number): Buffer {
  const range = ranges.find((item) => item.start <= start && item.end >= start + length);
  if (!range) fail();
  return range.bytes.subarray(start - range.start, start - range.start + length);
}

export function readPrimary(frame: Buffer): Primary {
  if (frame.length < PRIMARY_HEADER || frame.length > MAX_FRAME || !frame.subarray(0, 8).equals(SOURCE_MAGIC) || frame.readUInt16LE(8) !== LMU_PARTITION_SCHEMA_VERSION) fail();
  const originalLength = frame.readUInt32LE(28);
  const originalVersion = frame.readUInt16LE(32);
  const telemetryOffset = frame.readUInt32LE(36);
  const scoringOffset = frame.readUInt32LE(40);
  const contextOffset = frame.readUInt32LE(44);
  const contextLength = frame.readUInt32LE(48);
  const projectedLength = frame.readUInt32LE(52);
  if ((originalVersion !== 2 && originalVersion !== 3) || originalLength < NATIVE_END || originalLength > MAX_FRAME) fail();
  if (originalVersion === 2 ? originalLength !== NATIVE_END || contextOffset || contextLength || projectedLength : contextOffset !== NATIVE_END + 4 || contextLength !== originalLength - contextOffset || projectedLength > contextLength) fail();
  const telemetryStart = HEADER + LMU_TELEMETRY_INFO_OFFSET;
  const scoringStart = HEADER + LMU_SCORING_VEHICLES_OFFSET;
  if (telemetryOffset !== ABSENT && (telemetryOffset < telemetryStart || telemetryOffset + LMU_TELEMETRY_INFO_SIZE > NATIVE_END || (telemetryOffset - telemetryStart) % LMU_TELEMETRY_INFO_SIZE)) fail();
  if (scoringOffset !== ABSENT && (scoringOffset < scoringStart || scoringOffset + LMU_SCORING_VEHICLE_SIZE > scoringStart + LMU_MAX_VEHICLES * LMU_SCORING_VEHICLE_SIZE || (scoringOffset - scoringStart) % LMU_SCORING_VEHICLE_SIZE)) fail();
  const ranges = readRanges(frame, PRIMARY_HEADER, frame.readUInt16LE(34), originalLength);
  const allowed: Range[] = [
    { start: HEADER, end: scoringStart },
    { start: HEADER + LMU_TELEMETRY_HEADER_OFFSET, end: telemetryStart },
  ];
  if (telemetryOffset !== ABSENT) allowed.push({ start: telemetryOffset, end: telemetryOffset + LMU_TELEMETRY_INFO_SIZE });
  if (scoringOffset !== ABSENT) allowed.push({ start: scoringOffset, end: scoringOffset + LMU_SCORING_VEHICLE_SIZE });
  if (contextOffset) allowed.push({ start: NATIVE_END, end: originalLength });
  for (const range of ranges) if (!allowed.some((item) => item.start <= range.start && item.end >= range.end)) fail();
  sourceSlice(ranges, HEADER, LMU_SCORING_VEHICLES_OFFSET);
  sourceSlice(ranges, HEADER + LMU_TELEMETRY_HEADER_OFFSET, 4);
  if (telemetryOffset !== ABSENT) sourceSlice(ranges, telemetryOffset, LMU_TELEMETRY_INFO_SIZE);
  if (scoringOffset !== ABSENT) sourceSlice(ranges, scoringOffset, LMU_SCORING_VEHICLE_SIZE);
  return { originalLength, originalVersion, telemetryOffset, scoringOffset, contextOffset, contextLength, projectedLength, ranges };
}

export function isLMUPartitionPrimary(frame: Buffer): boolean {
  try { readPrimary(frame); return true; } catch { return false; }
}

export function isLMUPartitionCompanion(frame: Buffer): boolean {
  try {
    const version = frame.readUInt16LE(8);
    if (frame.length < COMPANION_HEADER || frame.length > MAX_FRAME || !frame.subarray(0, 8).equals(LMU_COMPANION_MAGIC) || (version !== 1 && version !== COMPANION_VERSION)) return false;
    const length = frame.readUInt32LE(12);
    if (length < NATIVE_END || length > MAX_FRAME) return false;
    readRanges(frame, COMPANION_HEADER, frame.readUInt16LE(10), length);
    return true;
  } catch { return false; }
}
