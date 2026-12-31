import { crc32, zstdCompressSync, zstdDecompressSync } from "node:zlib";

/** Leading bytes of a compact capture file: "RQCF", then the file version. */
const FILE_MAGIC = 0x46435152;
const FILE_VERSION = 1;
export const COMPACT_FILE_HEADER_BYTES = 8;
const CHUNK_MAGIC = 0x4b435152;
const CHUNK_VERSION = 1;
const CHUNK_HEADER_BYTES = 68;
const CHUNK_CRC_OFFSET = CHUNK_HEADER_BYTES - 4;
const TRAILER_MAGIC = 0x45435152;
export const TRAILER_BYTES = 24;
const TRAILER_CRC_OFFSET = TRAILER_BYTES - 8;
const INDEX_ENTRY_BYTES = 28;

export const MAX_RECORD_BYTES = 16 * 1024 * 1024;
export const CHUNK_RECORDS = 4000;
/** Soft writer limit; one record may still exceed it on its own. */
export const CHUNK_PAYLOAD_BYTES = 8 * 1024 * 1024;
/** Order bytes from here on are not group numbers. */
export const MAX_CHUNK_GROUPS = 250;
export const ORDER_METADATA = 254;
export const ORDER_EXTENDED_FRAME = 255;
export const GROUP_ENTRY_BYTES = 12;
export const SIDE_LENGTHS_BYTES = 8;
export const WORD_BYTES = 8;

const MAX_READ_CHUNK_RECORDS = 65_536;
const MAX_READ_SECTION_BYTES = 2 * MAX_RECORD_BYTES;
const MAX_INDEX_CHUNKS = 65_536;

export interface CompactChunk {
  readonly fileOffset: number;
  readonly storedLength: number;
  /** Offsets in the source capture, not in the compact file. */
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly recordCount: number;
  readonly frameCount: number;
}

export interface CompactCaptureIndex {
  readonly chunks: readonly CompactChunk[];
  /** Decoded length of the capture this file replaces. */
  readonly sourceByteLength: number;
  /** Frame total held by the source's 12-byte META header. */
  readonly totalFrames: number;
}

export interface ChunkSections {
  readonly recordCount: number;
  readonly frameCount: number;
  readonly groupCount: number;
  /** Decoded frames, each padded to whole words. */
  readonly frameBytes: number;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly side: Buffer;
  readonly bitmaps: Buffer;
  readonly values: Buffer;
}

export function wordCount(byteLength: number): number {
  return Math.ceil(byteLength / WORD_BYTES);
}

export function isCompactCapture(leadingBytes: Uint8Array): boolean {
  return leadingBytes.length >= 4 && leadingBytes[0] === 0x52 && leadingBytes[1] === 0x51 && leadingBytes[2] === 0x43 && leadingBytes[3] === 0x46;
}

export function encodeFileHeader(): Buffer {
  const header = Buffer.allocUnsafe(COMPACT_FILE_HEADER_BYTES);
  header.writeUInt32LE(FILE_MAGIC, 0);
  header.writeUInt32LE(FILE_VERSION, 4);
  return header;
}

function readSafeInteger(bytes: Buffer, offset: number): number {
  const value = Number(bytes.readBigUInt64LE(offset));
  if (!Number.isSafeInteger(value)) throw new Error("Invalid compact capture offset");
  return value;
}

export function encodeChunk(chunk: ChunkSections): Buffer {
  const sections = [chunk.side, chunk.bitmaps, chunk.values];
  const stored = sections.map((section) => section.length === 0 ? section : zstdCompressSync(section));
  const header = Buffer.allocUnsafe(CHUNK_HEADER_BYTES);
  header.writeUInt32LE(CHUNK_MAGIC, 0);
  header.writeUInt32LE(CHUNK_VERSION, 4);
  header.writeUInt32LE(chunk.recordCount, 8);
  header.writeUInt32LE(chunk.frameCount, 12);
  header.writeUInt32LE(chunk.groupCount, 16);
  header.writeUInt32LE(chunk.frameBytes, 20);
  header.writeBigUInt64LE(BigInt(chunk.sourceStart), 24);
  header.writeBigUInt64LE(BigInt(chunk.sourceEnd), 32);
  sections.forEach((section, index) => {
    header.writeUInt32LE(section.length, 40 + index * 8);
    header.writeUInt32LE(stored[index]!.length, 44 + index * 8);
  });
  let checksum = crc32(header.subarray(0, CHUNK_CRC_OFFSET));
  for (const section of stored) checksum = crc32(section, checksum);
  header.writeUInt32LE(checksum, CHUNK_CRC_OFFSET);
  return Buffer.concat([header, ...stored]);
}

function decompressSection(stored: Buffer, byteLength: number): Buffer {
  if (byteLength === 0 && stored.length === 0) return stored;
  const decoded = zstdDecompressSync(stored, { maxOutputLength: byteLength });
  if (decoded.length !== byteLength) throw new Error("Invalid compact capture chunk: section length mismatch");
  return decoded;
}

/** Checks the stored chunk against its index entry and its checksum before anything is decompressed. */
export function decodeChunkSections(stored: Buffer, entry: CompactChunk): ChunkSections {
  if (stored.length !== entry.storedLength) throw new Error(`Truncated compact capture chunk at ${entry.sourceStart}`);
  if (stored.readUInt32LE(0) !== CHUNK_MAGIC) throw new Error(`Invalid compact capture chunk at ${entry.sourceStart}`);
  const version = stored.readUInt32LE(4);
  if (version !== CHUNK_VERSION) throw new Error(`Unsupported compact capture chunk version ${version}`);
  const checksum = crc32(stored.subarray(CHUNK_HEADER_BYTES), crc32(stored.subarray(0, CHUNK_CRC_OFFSET)));
  if (checksum !== stored.readUInt32LE(CHUNK_CRC_OFFSET)) throw new Error(`Compact capture chunk checksum mismatch at ${entry.sourceStart}`);
  const header = {
    recordCount: stored.readUInt32LE(8),
    frameCount: stored.readUInt32LE(12),
    groupCount: stored.readUInt32LE(16),
    frameBytes: stored.readUInt32LE(20),
    sourceStart: readSafeInteger(stored, 24),
    sourceEnd: readSafeInteger(stored, 32),
  };
  if (header.recordCount !== entry.recordCount || header.frameCount !== entry.frameCount ||
      header.sourceStart !== entry.sourceStart || header.sourceEnd !== entry.sourceEnd) {
    throw new Error(`Compact capture chunk does not match its index at ${entry.sourceStart}`);
  }
  if (header.groupCount > MAX_CHUNK_GROUPS || header.frameBytes > MAX_READ_SECTION_BYTES) throw new Error("Compact capture chunk exceeds its size limit");
  let at = CHUNK_HEADER_BYTES;
  const section = (index: number): Buffer => {
    const byteLength = stored.readUInt32LE(40 + index * 8);
    const storedLength = stored.readUInt32LE(44 + index * 8);
    if (byteLength > MAX_READ_SECTION_BYTES) throw new Error("Compact capture chunk exceeds its size limit");
    if (at + storedLength > stored.length) throw new Error("Truncated compact capture chunk section");
    const bytes = stored.subarray(at, at + storedLength);
    at += storedLength;
    return decompressSection(bytes, byteLength);
  };
  const sections = { ...header, side: section(0), bitmaps: section(1), values: section(2) };
  if (at !== stored.length) throw new Error("Invalid compact capture chunk length");
  return sections;
}

export function encodeIndex(index: CompactCaptureIndex): Buffer {
  const indexBytes = index.chunks.length * INDEX_ENTRY_BYTES;
  const bytes = Buffer.allocUnsafe(indexBytes + TRAILER_BYTES);
  index.chunks.forEach((chunk, position) => {
    const at = position * INDEX_ENTRY_BYTES;
    bytes.writeBigUInt64LE(BigInt(chunk.sourceStart), at);
    bytes.writeBigUInt64LE(BigInt(chunk.sourceEnd), at + 8);
    bytes.writeUInt32LE(chunk.storedLength, at + 16);
    bytes.writeUInt32LE(chunk.recordCount, at + 20);
    bytes.writeUInt32LE(chunk.frameCount, at + 24);
  });
  bytes.writeUInt32LE(index.chunks.length, indexBytes);
  bytes.writeUInt32LE(index.totalFrames, indexBytes + 4);
  bytes.writeBigUInt64LE(BigInt(index.sourceByteLength), indexBytes + 8);
  bytes.writeUInt32LE(crc32(bytes.subarray(0, indexBytes + TRAILER_CRC_OFFSET)), indexBytes + TRAILER_CRC_OFFSET);
  bytes.writeUInt32LE(TRAILER_MAGIC, indexBytes + TRAILER_BYTES - 4);
  return bytes;
}

export function decodeFileHeader(header: Buffer): void {
  if (!isCompactCapture(header)) throw new Error("Not a compact capture");
  if (header.length < COMPACT_FILE_HEADER_BYTES) throw new Error("Truncated compact capture header");
  const version = header.readUInt32LE(4);
  if (version !== FILE_VERSION) throw new Error(`Unsupported compact capture version ${version}`);
}

/** Bytes of the index that end the file, read from the trailer alone. */
export function readIndexByteLength(trailer: Buffer): number {
  if (trailer.length !== TRAILER_BYTES || trailer.readUInt32LE(TRAILER_BYTES - 4) !== TRAILER_MAGIC) {
    throw new Error("Truncated compact capture: index is missing");
  }
  const chunkCount = trailer.readUInt32LE(0);
  if (chunkCount > MAX_INDEX_CHUNKS) throw new Error("Compact capture index exceeds its size limit");
  return chunkCount * INDEX_ENTRY_BYTES + TRAILER_BYTES;
}

export function decodeIndex(bytes: Buffer, fileSize: number): CompactCaptureIndex {
  const trailerOffset = bytes.length - TRAILER_BYTES;
  if (crc32(bytes.subarray(0, trailerOffset + TRAILER_CRC_OFFSET)) !== bytes.readUInt32LE(trailerOffset + TRAILER_CRC_OFFSET)) {
    throw new Error("Compact capture index checksum mismatch");
  }
  const sourceByteLength = readSafeInteger(bytes, trailerOffset + 8);
  const chunks: CompactChunk[] = [];
  let fileOffset = COMPACT_FILE_HEADER_BYTES;
  let previousEnd = 0;
  for (let at = 0; at < trailerOffset; at += INDEX_ENTRY_BYTES) {
    const chunk: CompactChunk = {
      fileOffset,
      sourceStart: readSafeInteger(bytes, at),
      sourceEnd: readSafeInteger(bytes, at + 8),
      storedLength: bytes.readUInt32LE(at + 16),
      recordCount: bytes.readUInt32LE(at + 20),
      frameCount: bytes.readUInt32LE(at + 24),
    };
    if (chunk.sourceStart < previousEnd || chunk.sourceEnd <= chunk.sourceStart || chunk.storedLength < CHUNK_HEADER_BYTES ||
        chunk.storedLength > 2 * MAX_READ_SECTION_BYTES || chunk.recordCount === 0 || chunk.recordCount > MAX_READ_CHUNK_RECORDS ||
        chunk.frameCount > chunk.recordCount) {
      throw new Error("Invalid compact capture index");
    }
    chunks.push(chunk);
    previousEnd = chunk.sourceEnd;
    fileOffset += chunk.storedLength;
  }
  if (fileOffset + bytes.length !== fileSize || sourceByteLength < previousEnd) throw new Error("Compact capture index does not match its file");
  return { chunks, sourceByteLength, totalFrames: bytes.readUInt32LE(trailerOffset + 4) };
}
