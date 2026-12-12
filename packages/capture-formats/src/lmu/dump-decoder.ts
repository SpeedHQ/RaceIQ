import { LMU_MAX_SOURCE_FRAME_SIZE } from "./source-frame";

export const LMU_DUMP_MAGIC = Buffer.from("LMUQDMP\0", "ascii");
/** v1 holds processed source frames only; v2 may also hold raw shared-memory records. */
export const LMU_DUMP_LEGACY_VERSION = 1;
export const LMU_DUMP_VERSION = 2;
export const LMU_DUMP_HEADER_SIZE = 16;
export const LMU_DUMP_FRAME_HEADER_SIZE = 5;
export const LMU_DUMP_SOURCE_FRAME_TYPE = 0;
/** v2 record: the whole LMU_Data mapping as read from the game, for later reprocessing. */
export const LMU_DUMP_RAW_MEMORY_TYPE = 1;
/** wallMs f64, monotonicMs f64, mode u8 (0 = bytes follow, 1 = identical to the previous raw record). */
export const LMU_DUMP_RAW_MEMORY_HEADER_SIZE = 17;
export const LMU_DUMP_RAW_MEMORY_NEW = 0;
export const LMU_DUMP_RAW_MEMORY_SAME = 1;

export interface LMUDumpRecord {
  readonly type: number;
  readonly payload: Buffer;
}

export interface LMURawMemoryRecord {
  readonly wallMs: number;
  readonly monotonicMs: number;
  /** Whole mapping; identical consecutive copies are stored once and repeated here. */
  readonly memory: Buffer;
}

export function hasLMUDumpMagic(bytes: Buffer): boolean {
  return bytes.length >= LMU_DUMP_MAGIC.length
    && bytes.subarray(0, LMU_DUMP_MAGIC.length).equals(LMU_DUMP_MAGIC);
}

function isReadableVersion(bytes: Buffer): boolean {
  if (bytes.length < LMU_DUMP_HEADER_SIZE || !hasLMUDumpMagic(bytes)) return false;
  const version = bytes.readUInt32LE(8);
  return version === LMU_DUMP_LEGACY_VERSION || version === LMU_DUMP_VERSION;
}

/** Every complete record of an LMU dump (all versions), payloads viewing `bytes`. */
export function* iterateLMUDumpRecords(bytes: Buffer): Generator<LMUDumpRecord> {
  if (!isReadableVersion(bytes)) return;
  const declared = bytes.readUInt32LE(12);
  const maximum = declared === 0 ? Number.MAX_SAFE_INTEGER : declared;
  let offset = LMU_DUMP_HEADER_SIZE;
  for (let count = 0; count < maximum && offset + LMU_DUMP_FRAME_HEADER_SIZE <= bytes.length; count++) {
    const type = bytes.readUInt8(offset);
    const size = bytes.readUInt32LE(offset + 1);
    offset += LMU_DUMP_FRAME_HEADER_SIZE;
    if (offset + size > bytes.length) return;
    yield { type, payload: bytes.subarray(offset, offset + size) };
    offset += size;
  }
}

/** Raw shared-memory records of a v2 dump, in capture order. */
export function* iterateLMURawMemory(bytes: Buffer): Generator<LMURawMemoryRecord> {
  let memory: Buffer | null = null;
  for (const { type, payload } of iterateLMUDumpRecords(bytes)) {
    if (type !== LMU_DUMP_RAW_MEMORY_TYPE || payload.length < LMU_DUMP_RAW_MEMORY_HEADER_SIZE) continue;
    const mode = payload.readUInt8(16);
    if (mode === LMU_DUMP_RAW_MEMORY_NEW) memory = payload.subarray(LMU_DUMP_RAW_MEMORY_HEADER_SIZE);
    else if (mode !== LMU_DUMP_RAW_MEMORY_SAME || !memory) continue;
    yield { wallMs: payload.readDoubleLE(0), monotonicMs: payload.readDoubleLE(8), memory };
  }
}

/** Decode processed source frames from LMU dump-mode bytes; raw records are skipped. */
export function readLMUFramesFromBuffer(bytes: Buffer, limit?: number): Buffer[] {
  const frames: Buffer[] = [];
  for (const { type, payload } of iterateLMUDumpRecords(bytes)) {
    if (type !== LMU_DUMP_SOURCE_FRAME_TYPE) {
      // v1 never has other types: an unknown one marks a damaged file.
      if (bytes.readUInt32LE(8) === LMU_DUMP_LEGACY_VERSION) break;
      continue;
    }
    if (payload.length === 0 || payload.length > LMU_MAX_SOURCE_FRAME_SIZE) break;
    frames.push(Buffer.from(payload));
    if (limit !== undefined && frames.length >= limit) break;
  }
  return frames;
}
