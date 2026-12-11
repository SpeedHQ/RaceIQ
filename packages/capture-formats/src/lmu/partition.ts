import { createHash } from "node:crypto";
import type { LMUSourceFrame } from "./source-frame";
import type { LmuLiveContext } from "@raceiq/shared/telemetry/lmu";
import { decodeLmuContext, decodeLmuContextJson, decodeLmuContextKey, isLmuLiveContextWire } from "@raceiq/shared/telemetry/lmu-context";
import {
  LMU_MAX_VEHICLES, LMU_SHARED_MEMORY_SIZE, LMU_SCORING_INFO_OFFSET,
  LMU_SCORING_INFO_SIZE, LMU_SCORING_INFO, LMU_SCORING_VEHICLES_OFFSET,
  LMU_SCORING_VEHICLE_SIZE, LMU_SCORING_VEHICLE, LMU_TELEMETRY_HEADER_OFFSET,
  LMU_TELEMETRY_INFO_OFFSET, LMU_TELEMETRY_INFO_SIZE, LMU_TELEMETRY,
} from "./layout";

const SOURCE_MAGIC = Buffer.from("RQLMUSF\0", "ascii");
export const LMU_COMPANION_MAGIC = Buffer.from("RQLMUCP\0", "ascii");
export const LMU_PARTITION_SCHEMA_VERSION = 5;
const HEADER = 28;
const PRIMARY_HEADER = 56;
const COMPANION_HEADER = 80;
/**
 * Companion digests guard corruption and mispairing, not forgery, so v2 uses XXH3-64 (little-endian, rest zero)
 * where v1 used SHA-256: bytes 16..48 hold the primary's digest (the pair key), bytes 48..80 the restored frame's.
 */
const COMPANION_VERSION = 2;
/** Companion version of recordings and archives written before v2; they stay readable. */
export const LMU_COMPANION_SHA256_VERSION = 1;
const NATIVE_END = HEADER + LMU_SHARED_MEMORY_SIZE;
const MAX_CACHED_CONTEXT_BYTES = 1024 * 1024;
const MAX_FRAME = 16 * 1024 * 1024;
const ABSENT = 0xffffffff;
type Range = { start: number; end: number };
type StoredRange = Range & { bytes: Buffer };
interface Primary {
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
function space(byte: number): boolean { return byte === 32 || byte === 9 || byte === 10 || byte === 13; }

/** Scan a fully parsed JSON root, rejecting duplicate names before selecting raw spans. */
export function lmuContextProperty(json: Buffer, property: string, keyRange?: Range): { property: Range; value: Range } | null {
  return scanContextProperty(json, property, keyRange, false);
}

export function probeLmuContextKey(json: Buffer): Range | undefined {
  return scanContextProperty(json, "key", undefined, true)?.value;
}

function scanContextProperty(json: Buffer, property: string, keyRange: Range | undefined, firstMatch: boolean): { property: Range; value: Range } | null {
  let cursor = 0;
  const whitespace = () => { while (cursor < json.length && space(json[cursor]!)) cursor++; };
  const stringEnd = () => {
    if (json[cursor++] !== 34) fail();
    while (cursor < json.length) {
      const quote = json.indexOf(34, cursor);
      if (quote < 0) fail();
      let firstEscape = quote;
      while (json[firstEscape - 1] === 92) firstEscape--;
      cursor = quote + 1;
      if (!((quote - firstEscape) & 1)) return;
    }
    fail();
  };
  const valueEnd = () => {
    if (json[cursor] === 34) { stringEnd(); return; }
    if (json[cursor] === 123 || json[cursor] === 91) {
      const closers: number[] = [];
      do {
        const byte = json[cursor]!;
        if (byte === 34) { stringEnd(); continue; }
        cursor++;
        if (byte === 123) closers.push(125);
        else if (byte === 91) closers.push(93);
        else if (byte === 125 || byte === 93) { if (closers.pop() !== byte) fail(); }
        if (cursor > json.length) fail();
      } while (closers.length && cursor < json.length);
      if (closers.length) fail();
      return;
    }
    const start = cursor;
    while (cursor < json.length && json[cursor] !== 44 && json[cursor] !== 125 && !space(json[cursor]!)) cursor++;
    if (cursor === start) fail();
  };
  whitespace();
  if (json[cursor++] !== 123) fail();
  let precedingComma = -1;
  let result: { property: Range; value: Range } | null = null;
  const names = new Set<string>();
  while (true) {
    whitespace();
    if (json[cursor] === 125) { cursor++; break; }
    const start = cursor;
    stringEnd();
    const name: unknown = JSON.parse(json.subarray(start, cursor).toString("utf8"));
    if (typeof name !== "string" || names.has(name)) fail();
    names.add(name);
    whitespace();
    if (json[cursor++] !== 58) fail();
    whitespace();
    const valueStart = cursor;
    valueEnd();
    const end = cursor;
    if (keyRange && name === "key") { keyRange.start = valueStart; keyRange.end = end; }
    whitespace();
    const comma = json[cursor] === 44 ? cursor : -1;
    if (name === property) result = {
      property: comma >= 0 ? { start, end: comma + 1 } : { start: precedingComma >= 0 ? precedingComma : start, end },
      value: { start: valueStart, end },
    };
    if (firstMatch && result) return result;
    if (comma < 0) { if (json[cursor++] !== 125) fail(); break; }
    precedingComma = comma;
    cursor++;
  }
  whitespace();
  if (cursor !== json.length) fail();
  return result;
}

function complement(ranges: readonly Range[], end: number): Range[] {
  let cursor = HEADER;
  const result: Range[] = [];
  for (const range of ranges) {
    if (range.start < cursor || range.end <= range.start || range.end > end) fail();
    if (range.start > cursor) result.push({ start: cursor, end: range.start });
    cursor = range.end;
  }
  if (cursor < end) result.push({ start: cursor, end });
  return result;
}

function encodeRanges(header: Buffer, ranges: readonly Range[], original: Buffer): Buffer {
  const size = header.length + ranges.length * 8 + ranges.reduce((sum, range) => sum + range.end - range.start, 0);
  if (size > MAX_FRAME || ranges.length > 0xffff) fail();
  const output = Buffer.allocUnsafe(size);
  header.copy(output);
  let descriptor = header.length;
  let cursor = header.length + ranges.length * 8;
  for (const range of ranges) {
    output.writeUInt32LE(range.start, descriptor);
    output.writeUInt32LE(range.end - range.start, descriptor + 4);
    descriptor += 8;
    original.copy(output, cursor, range.start, range.end);
    cursor += range.end - range.start;
  }
  return output;
}

function readRanges(frame: Buffer, header: number, count: number, originalLength: number): StoredRange[] {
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

function sourceSlice(ranges: readonly StoredRange[], start: number, length: number): Buffer {
  const range = ranges.find((item) => item.start <= start && item.end >= start + length);
  if (!range) fail();
  return range.bytes.subarray(start - range.start, start - range.start + length);
}

function readPrimary(frame: Buffer): Primary {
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
export function getLMUPartitionSourceLength(frame: Buffer): number | null {
  try { return readPrimary(frame).originalLength; } catch { return null; }
}

function primaryDigest(primary: Buffer, companionVersion: number): Buffer {
  if (companionVersion === LMU_COMPANION_SHA256_VERSION) return createHash("sha256").update(primary).digest();
  const digest = Buffer.alloc(32);
  digest.writeBigUInt64LE(Bun.hash.xxHash3(primary));
  return digest;
}

export function getLMUCompanionVersion(companion: Buffer): number {
  return companion.readUInt16LE(8);
}

/**
 * Pair identity is content-bound, never a nearest-timestamp association. A primary's key is the digest a
 * companion of `companionVersion` stores for it, so pairing with an older companion passes that companion's version.
 */
export function getLMUPartitionKey(frame: Buffer, companionVersion = COMPANION_VERSION): string | null {
  if (isLMUPartitionCompanion(frame)) return frame.subarray(16, 48).toString("hex");
  return isLMUPartitionPrimary(frame) ? primaryDigest(frame, companionVersion).toString("hex") : null;
}

export type LMUContextDecoder = (bytes: Buffer, projected?: boolean, unavailable?: boolean) => LMUSourceFrame["lmuContext"] | null;

/**
 * Reuses the previous context while only its `key` changes between frames. Acceleration state only: every
 * context remains independently decodable after a reset.
 */
export function createLMUContextDecoder(): { decode: LMUContextDecoder; reset(): void } {
  let previous: { bytes: Buffer; start: number; end: number; verified: boolean; context: LmuLiveContext; projected: boolean; unavailable: boolean } | undefined;
  let previousMissed = false;
  const uniqueCachedKey = (bytes: Buffer): boolean => {
    try { return lmuContextProperty(bytes, "key") !== null; }
    catch { return false; }
  };
  return {
    decode(bytes, projected = false, unavailable = false) {
      try {
        if (previous && previous.projected === projected && previous.unavailable === unavailable) {
          const { start, end, context } = previous;
          const suffixLength = previous.bytes.length - end;
          const nextEnd = bytes.length - suffixLength;
          if (nextEnd > start && bytes.subarray(0, start).equals(previous.bytes.subarray(0, start)) &&
              bytes.subarray(nextEnd).equals(previous.bytes.subarray(end)) && (previous.verified || uniqueCachedKey(previous.bytes))) {
            previous.verified = true;
            previousMissed = false;
            const key = decodeLmuContextKey(JSON.parse(bytes.subarray(start, nextEnd).toString("utf8")));
            if (!key || (context.supplemental.length > 0 && key.sessionKey !== context.key.sessionKey)) {
              previous = undefined;
              return null;
            }
            return Object.freeze({ ...context, key });
          }
        }
        const probeOnly = previous !== undefined && previousMissed;
        previousMissed = previous !== undefined;
        previous = undefined;
        const context = decodeLmuContextJson(bytes.toString("utf8"), projected, unavailable);
        if (!context) return null;
        try {
          const range = probeOnly ? probeLmuContextKey(bytes) : lmuContextProperty(bytes, "key")?.value;
          if (range) previous = { bytes: Buffer.from(bytes), ...range, verified: !probeOnly, context, projected, unavailable };
        } catch {}
        return context;
      } catch {
        previous = undefined;
        return null;
      }
    },
    reset() { previous = undefined; previousMissed = false; },
  };
}

export function decodeLMUPartitionPrimary(frame: Buffer, decodeContext?: LMUContextDecoder): LMUSourceFrame | null {
  try {
    const primary = readPrimary(frame);
    let lmuContext: LMUSourceFrame["lmuContext"];
    if (primary.contextOffset) {
      const parts = primary.ranges.flatMap((range) => {
        const start = Math.max(range.start, primary.contextOffset);
        return range.end > start ? [range.bytes.subarray(start - range.start)] : [];
      });
      const bytes = parts.length === 1 ? parts[0]! : Buffer.concat(parts);
      if (bytes.length !== primary.projectedLength) return null;
      if (decodeContext) lmuContext = decodeContext(bytes, true, primary.telemetryOffset === ABSENT) ?? undefined;
      else {
        const parsed = JSON.parse(bytes.toString("utf8"));
        if (Object.prototype.hasOwnProperty.call(parsed, "competitors")) return null;
        lmuContext = decodeLmuContext(primary.telemetryOffset === ABSENT ? { ...parsed, status: "unavailable" } : parsed) ?? undefined;
      }
      if (!lmuContext) return null;
    }
    const telemetry = primary.telemetryOffset === ABSENT ? Buffer.alloc(0) : sourceSlice(primary.ranges, primary.telemetryOffset, LMU_TELEMETRY_INFO_SIZE);
    const playerScoring = primary.scoringOffset === ABSENT ? null : sourceSlice(primary.ranges, primary.scoringOffset, LMU_SCORING_VEHICLE_SIZE);
    if (!Number.isFinite(frame.readDoubleLE(20)) || frame.readDoubleLE(20) < 0) return null;
    if (lmuContext && telemetry.length && lmuContext.playerVehicleId !== telemetry.readInt32LE(LMU_TELEMETRY.id)) return null;
    return {
      schemaVersion: 5, gameVersion: frame.readInt32LE(12), sessionEvent: frame.readUInt32LE(16),
      captureTimestampMs: frame.readDoubleLE(20), telemetry,
      scoringInfo: sourceSlice(primary.ranges, HEADER + LMU_SCORING_INFO_OFFSET, LMU_SCORING_INFO_SIZE),
      playerScoring, ...(lmuContext ? { lmuContext } : {}),
    };
  } catch { return null; }
}

export class LMUPartitionContextCache {
  private previous?: { bytes: Buffer; range: Range; removed: Range | null; session: string | null; keyAllowedWithoutPlayer: boolean };
  /** Decodes the projected context of each primary this cache partitions, so a stable context is parsed once, not per frame. */
  readonly context = createLMUContextDecoder();

  project(json: Buffer, hasPlayer: boolean) {
    const previous = this.previous;
    if (previous && json.length <= MAX_CACHED_CONTEXT_BYTES) {
      const { start } = previous.range;
      const delta = json.length - previous.bytes.length;
      const end = previous.range.end + delta;
      if (end > start && json.subarray(0, start).equals(previous.bytes.subarray(0, start)) &&
          json.subarray(end).equals(previous.bytes.subarray(previous.range.end))) {
        try {
          const key = JSON.parse(json.toString("utf8", start, end));
          if (key && (previous.session === null || previous.session === key.sessionKey)) {
            const span = previous.removed;
            const removed = delta && span && span.start >= previous.range.end ? { start: span.start + delta, end: span.end + delta } : span;
            return { removed, keyAllowed: hasPlayer || previous.keyAllowedWithoutPlayer };
          }
        } catch {}
      }
    }
    const range = { start: 0, end: 0 };
    const result = inspectPartitionContext(json, hasPlayer, range);
    this.previous = undefined;
    if (range.end && json.length <= MAX_CACHED_CONTEXT_BYTES) {
      const bytes = previous?.bytes.length === json.length ? previous.bytes : Buffer.allocUnsafe(json.length);
      json.copy(bytes);
      this.previous = { bytes, range, removed: result.removed, session: result.session, keyAllowedWithoutPlayer: result.keyAllowedWithoutPlayer };
    }
    return result;
  }
}

function inspectPartitionContext(json: Buffer, hasPlayer: boolean, range?: Range) {
  const wire: unknown = JSON.parse(json.toString("utf8"));
  if (!isLmuLiveContextWire(wire)) fail();
  const removed = lmuContextProperty(json, "competitors", range)?.property ?? null;
  const keyAllowedWithoutPlayer = wire.playerVehicleId === null && wire.competitors !== undefined;
  return { removed, keyAllowed: hasPlayer || keyAllowedWithoutPlayer, keyAllowedWithoutPlayer, session: wire.supplemental.length ? wire.key.sessionKey : null };
}

export function partitionLMUSourceFrame(frame: Buffer, includeCompanion = true, cache?: LMUPartitionContextCache): { primary: Buffer; companion: Buffer | null; frameKey?: LmuLiveContext["key"] } | null {
  if (frame.length >= 10 && frame.readUInt16LE(8) === 5) return decodeLMUPartitionPrimary(frame, cache?.context.decode) ? { primary: frame, companion: null } : null;
  if (frame.length < NATIVE_END || frame.length > MAX_FRAME || !frame.subarray(0, 8).equals(SOURCE_MAGIC)) return null;
  const version = frame.readUInt16LE(8);
  if (version !== 2 && version !== 3) return null;
  try {
    const memory = frame.subarray(HEADER, NATIVE_END);
    const count = memory.readUInt8(LMU_TELEMETRY_HEADER_OFFSET);
    const slot = memory.readUInt8(LMU_TELEMETRY_HEADER_OFFSET + 1);
    const hasPlayer = memory.readUInt8(LMU_TELEMETRY_HEADER_OFFSET + 2) !== 0;
    const scoringCount = memory.readInt32LE(LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.numberOfVehicles);
    if (count > LMU_MAX_VEHICLES || scoringCount < 0 || scoringCount > LMU_MAX_VEHICLES || (hasPlayer && slot >= count)) fail();
    const telemetryOffset = hasPlayer ? HEADER + LMU_TELEMETRY_INFO_OFFSET + slot * LMU_TELEMETRY_INFO_SIZE : ABSENT;
    let scoringOffset = ABSENT;
    if (hasPlayer) {
      const id = frame.readInt32LE(telemetryOffset + LMU_TELEMETRY.id);
      let telemetryMatches = 0, scoringMatches = 0, players = 0;
      for (let index = 0; index < count; index++) if (memory.readInt32LE(LMU_TELEMETRY_INFO_OFFSET + index * LMU_TELEMETRY_INFO_SIZE) === id) telemetryMatches++;
      for (let index = 0; index < scoringCount; index++) {
        const offset = HEADER + LMU_SCORING_VEHICLES_OFFSET + index * LMU_SCORING_VEHICLE_SIZE;
        if (frame.readInt32LE(offset) === id) scoringMatches++;
        if (frame.readUInt8(offset + LMU_SCORING_VEHICLE.isPlayer)) {
          players++;
          if (frame.readInt32LE(offset) === id) scoringOffset = offset;
        }
      }
      if (id < 0 || telemetryMatches !== 1 || scoringMatches > 1 || players > 1 || (version === 3 && (players !== 1 || scoringOffset === ABSENT))) fail();
    }
    let contextOffset = 0, contextLength = 0, projectedLength = 0;
    let removed: Range | null = null;
    let keyAllowed = false;
    if (version === 3) {
      if (frame.length < NATIVE_END + 4) fail();
      contextOffset = NATIVE_END + 4;
      contextLength = frame.readUInt32LE(NATIVE_END);
      if (contextLength !== frame.length - contextOffset) fail();
      const json = frame.subarray(contextOffset);
      const projection = cache ? cache.project(json, hasPlayer) : inspectPartitionContext(json, hasPlayer);
      keyAllowed = projection.keyAllowed;
      removed = projection.removed;
      projectedLength = contextLength - (removed ? removed.end - removed.start : 0);
    } else if (frame.length !== NATIVE_END) fail();
    const ranges: Range[] = [
      { start: HEADER, end: HEADER + LMU_SCORING_VEHICLES_OFFSET },
      ...(scoringOffset === ABSENT ? [] : [{ start: scoringOffset, end: scoringOffset + LMU_SCORING_VEHICLE_SIZE }]),
      { start: HEADER + LMU_TELEMETRY_HEADER_OFFSET, end: HEADER + LMU_TELEMETRY_INFO_OFFSET },
      ...(telemetryOffset === ABSENT ? [] : [{ start: telemetryOffset, end: telemetryOffset + LMU_TELEMETRY_INFO_SIZE }]),
    ];
    if (version === 3) {
      if (removed) {
        ranges.push({ start: NATIVE_END, end: contextOffset + removed.start });
        if (contextOffset + removed.end < frame.length) ranges.push({ start: contextOffset + removed.end, end: frame.length });
      } else ranges.push({ start: NATIVE_END, end: frame.length });
    }
    const excluded = complement(ranges, frame.length);
    const header = Buffer.alloc(PRIMARY_HEADER);
    frame.copy(header, 0, 0, HEADER);
    header.writeUInt16LE(5, 8);
    header.writeUInt32LE(frame.length, 28);
    header.writeUInt16LE(version, 32);
    header.writeUInt16LE(ranges.length, 34);
    header.writeUInt32LE(telemetryOffset, 36);
    header.writeUInt32LE(scoringOffset, 40);
    header.writeUInt32LE(contextOffset, 44);
    header.writeUInt32LE(contextLength, 48);
    header.writeUInt32LE(projectedLength, 52);
    const primary = encodeRanges(header, ranges, frame);
    const decoded = decodeLMUPartitionPrimary(primary, cache?.context.decode);
    if (!decoded) fail();
    if (!includeCompanion) return { primary, companion: null };
    const companionHeader = Buffer.alloc(COMPANION_HEADER);
    LMU_COMPANION_MAGIC.copy(companionHeader);
    companionHeader.writeUInt16LE(COMPANION_VERSION, 8);
    companionHeader.writeUInt16LE(excluded.length, 10);
    companionHeader.writeUInt32LE(frame.length, 12);
    primaryDigest(primary, COMPANION_VERSION).copy(companionHeader, 16);
    companionHeader.writeBigUInt64LE(Bun.hash.xxHash3(frame), 48);
    return { primary, companion: encodeRanges(companionHeader, excluded, frame), frameKey: keyAllowed ? decoded.lmuContext?.key : undefined };
  } catch { return null; }
}

/** `primaryKey` is this primary's `getLMUPartitionKey` for the companion's version when the caller already paired by it; omitted, it is recomputed. */
export function restoreLMUSourceFrame(primary: Buffer, companion: Buffer, primaryKey?: string): Buffer {
  const metadata = readPrimary(primary);
  if (!isLMUPartitionCompanion(companion) || companion.readUInt32LE(12) !== metadata.originalLength ||
      (primaryKey ?? primaryDigest(primary, getLMUCompanionVersion(companion)).toString("hex")) !== companion.toString("hex", 16, 48)) fail();
  const other = readRanges(companion, COMPANION_HEADER, companion.readUInt16LE(10), metadata.originalLength);
  const ranges = [...metadata.ranges, ...other].sort((a, b) => a.start - b.start);
  let cursor = HEADER;
  for (const range of ranges) { if (range.start !== cursor) fail(); cursor = range.end; }
  // The restored bytes are digest-bound to the partitioned original, so decoding the primary here only repeats the consumer's decode.
  if (cursor !== metadata.originalLength) fail();
  const original = Buffer.allocUnsafe(metadata.originalLength);
  primary.copy(original, 0, 0, HEADER);
  original.writeUInt16LE(metadata.originalVersion, 8);
  for (const range of ranges) range.bytes.copy(original, range.start);
  const intact = companion.readUInt16LE(8) === 1
    ? createHash("sha256").update(original).digest().equals(companion.subarray(48, 80))
    : Bun.hash.xxHash3(original) === companion.readBigUInt64LE(48);
  if (!intact) fail();
  return original;
}
