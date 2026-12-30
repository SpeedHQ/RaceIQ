import { promisify } from "node:util";
import { constants, zstdCompress, zstdDecompress, zstdDecompressSync } from "node:zlib";
import { checksum } from "@raceiq/shared/platform/runtime/checksum";

/**
 * A recording stored as standard zstd: a skippable frame with the decoded length, one frame per piece, and a
 * skippable frame with the piece table. Any zstd reader decodes the file, and each piece decodes on its own.
 */
const SKIPPABLE_FRAME_MAGIC = 0x184d2a5c;
const ZSTD_FRAME_MAGIC = 0xfd2fb528;
const FORMAT_TAG = Buffer.from("RIQZ", "latin1").readUInt32LE();
const FORMAT_VERSION = 1;
const COMPRESSION_LEVEL = 3;

const FRAME_PREFIX_BYTES = 8;
const VERSION_OFFSET = 12;
const DECODED_LENGTH_OFFSET = 16;
/** Leading bytes that identify the encoding and hold the decoded length. */
export const ZSTD_HEADER_BYTES = 24;
const TABLE_ENTRY_BYTES = 8;
/** Checksum, piece count and tag, at the very end so that the table can be found from the end of the file. */
const TABLE_FOOTER_BYTES = 16;

export interface StoredPiece {
  readonly offset: number;
  readonly length: number;
  readonly decodedOffset: number;
  readonly decodedLength: number;
}

export type PieceLengths = Pick<StoredPiece, "length" | "decodedLength">;

/** The part of `Blob` that reading pieces needs. */
export interface StoredBytesSource {
  readonly size: number;
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

/** The stored bytes are damaged or cut off, as opposed to a file that could not be read. */
export class DamagedZstdError extends Error {}

const compressAsync = promisify(zstdCompress);
const decompressAsync = promisify(zstdDecompress);

export function isZstdPieces(bytes: Uint8Array): boolean {
  if (bytes.length < VERSION_OFFSET) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, VERSION_OFFSET);
  return view.getUint32(0, true) === SKIPPABLE_FRAME_MAGIC && view.getUint32(FRAME_PREFIX_BYTES, true) === FORMAT_TAG;
}

/** Decoded length of the whole file from its leading bytes. */
export function readZstdDecodedLength(header: Buffer): number {
  if (!isZstdPieces(header) || header.length < ZSTD_HEADER_BYTES || header.readUInt32LE(4) !== ZSTD_HEADER_BYTES - FRAME_PREFIX_BYTES) {
    throw new DamagedZstdError("Zstd recording has a damaged header");
  }
  const version = header.readUInt32LE(VERSION_OFFSET);
  if (version !== FORMAT_VERSION) throw new Error(`Unsupported zstd recording version ${version}`);
  const decodedLength = header.readBigUInt64LE(DECODED_LENGTH_OFFSET);
  if (decodedLength > BigInt(Number.MAX_SAFE_INTEGER)) throw new DamagedZstdError("Zstd recording has an invalid decoded length");
  return Number(decodedLength);
}

export function encodeZstdHeader(decodedLength: number): Buffer {
  const header = Buffer.alloc(ZSTD_HEADER_BYTES);
  header.writeUInt32LE(SKIPPABLE_FRAME_MAGIC, 0);
  header.writeUInt32LE(ZSTD_HEADER_BYTES - FRAME_PREFIX_BYTES, 4);
  header.writeUInt32LE(FORMAT_TAG, FRAME_PREFIX_BYTES);
  header.writeUInt32LE(FORMAT_VERSION, VERSION_OFFSET);
  header.writeBigUInt64LE(BigInt(decodedLength), DECODED_LENGTH_OFFSET);
  return header;
}

export function encodeZstdPiece(decoded: Uint8Array): Promise<Buffer> {
  return compressAsync(decoded, {
    params: { [constants.ZSTD_c_compressionLevel]: COMPRESSION_LEVEL, [constants.ZSTD_c_checksumFlag]: 1 },
  });
}

/** Covers the header too, so a trailer cannot belong to a file with another decoded length. */
function tableChecksum(header: Buffer, entries: Buffer): bigint {
  return checksum(Buffer.concat([header.subarray(0, ZSTD_HEADER_BYTES), entries]));
}

export function encodeZstdTrailer(header: Buffer, pieces: readonly PieceLengths[]): Buffer {
  const entries = Buffer.alloc(pieces.length * TABLE_ENTRY_BYTES);
  for (const [index, { length, decodedLength }] of pieces.entries()) {
    entries.writeUInt32LE(length, index * TABLE_ENTRY_BYTES);
    entries.writeUInt32LE(decodedLength, index * TABLE_ENTRY_BYTES + 4);
  }
  const prefix = Buffer.alloc(FRAME_PREFIX_BYTES);
  prefix.writeUInt32LE(SKIPPABLE_FRAME_MAGIC, 0);
  prefix.writeUInt32LE(entries.length + TABLE_FOOTER_BYTES, 4);
  const footer = Buffer.alloc(TABLE_FOOTER_BYTES);
  footer.writeBigUInt64LE(tableChecksum(header, entries), 0);
  footer.writeUInt32LE(pieces.length, 8);
  footer.writeUInt32LE(FORMAT_TAG, 12);
  return Buffer.concat([prefix, entries, footer]);
}

/** Stored length of the trailer, from the last bytes of the file. */
function trailerLength(footer: Buffer, storedLength: number): number {
  const damaged = footer.length < TABLE_FOOTER_BYTES || footer.readUInt32LE(12) !== FORMAT_TAG;
  const length = damaged ? 0 : FRAME_PREFIX_BYTES + footer.readUInt32LE(8) * TABLE_ENTRY_BYTES + TABLE_FOOTER_BYTES;
  if (damaged || ZSTD_HEADER_BYTES + length > storedLength) throw new DamagedZstdError("Zstd recording has no complete piece table");
  return length;
}

function parsePieceTable(header: Buffer, trailer: Buffer, storedLength: number): StoredPiece[] {
  const total = readZstdDecodedLength(header);
  const entries = trailer.subarray(FRAME_PREFIX_BYTES, trailer.length - TABLE_FOOTER_BYTES);
  if (trailer.readUInt32LE(0) !== SKIPPABLE_FRAME_MAGIC || trailer.readUInt32LE(4) !== trailer.length - FRAME_PREFIX_BYTES
    || trailer.readBigUInt64LE(trailer.length - TABLE_FOOTER_BYTES) !== tableChecksum(header, entries)) {
    throw new DamagedZstdError("Zstd recording has a damaged piece table");
  }
  const pieces: StoredPiece[] = [];
  let offset = ZSTD_HEADER_BYTES;
  let decodedOffset = 0;
  for (let entry = 0; entry < entries.length; entry += TABLE_ENTRY_BYTES) {
    const length = entries.readUInt32LE(entry);
    const decodedLength = entries.readUInt32LE(entry + 4);
    pieces.push({ offset, length, decodedOffset, decodedLength });
    offset += length;
    decodedOffset += decodedLength;
  }
  if (offset + trailer.length !== storedLength || decodedOffset !== total) {
    throw new DamagedZstdError("Zstd recording does not have its recorded length");
  }
  return pieces;
}

/** Locates every piece of a file in memory. Rejects a file that is damaged or cut off. */
export function locateZstdPieces(stored: Buffer): StoredPiece[] {
  const length = trailerLength(stored.subarray(-TABLE_FOOTER_BYTES), stored.length);
  return parsePieceTable(stored.subarray(0, ZSTD_HEADER_BYTES), stored.subarray(-length), stored.length);
}

async function readRange(source: StoredBytesSource, start: number, end: number): Promise<Buffer> {
  const bytes = Buffer.from(await source.slice(start, end).arrayBuffer());
  if (bytes.length !== end - start) throw new Error("Zstd recording ended while it was read");
  return bytes;
}

/** Locates every piece of a file from its first and last bytes only. Rejects a file that is damaged or cut off. */
export async function readZstdPieces(source: StoredBytesSource): Promise<StoredPiece[]> {
  const { size } = source;
  if (size < ZSTD_HEADER_BYTES + TABLE_FOOTER_BYTES) throw new DamagedZstdError("Zstd recording has no complete piece table");
  const header = await readRange(source, 0, ZSTD_HEADER_BYTES);
  const length = trailerLength(await readRange(source, size - TABLE_FOOTER_BYTES, size), size);
  return parsePieceTable(header, await readRange(source, size - length, size), size);
}

function decodeOptions(stored: Uint8Array, decodedLength: number): { maxOutputLength: number } {
  if (stored.length < 4 || new DataView(stored.buffer, stored.byteOffset, 4).getUint32(0, true) !== ZSTD_FRAME_MAGIC) {
    throw new DamagedZstdError("Zstd piece does not start with a zstd frame");
  }
  return { maxOutputLength: Math.max(1, decodedLength) };
}

function requireDecodedLength(decoded: Buffer, decodedLength: number): Buffer {
  if (decoded.length !== decodedLength) throw new DamagedZstdError("Zstd piece does not have its recorded length");
  return decoded;
}

export function decodeZstdPiece(stored: Uint8Array, decodedLength: number): Buffer {
  return requireDecodedLength(zstdDecompressSync(stored, decodeOptions(stored, decodedLength)), decodedLength);
}

/** Decodes a file in memory. Rejects before decoding when it would exceed `maxOutputLength`. */
export function decodeZstdPieces(stored: Buffer, maxOutputLength: number): Buffer {
  const pieces = locateZstdPieces(stored);
  const total = readZstdDecodedLength(stored);
  if (total > maxOutputLength) throw new RangeError(`Zstd recording decodes to more than ${maxOutputLength} bytes`);
  return Buffer.concat(pieces.map(({ offset, length, decodedLength }) => decodeZstdPiece(stored.subarray(offset, offset + length), decodedLength)), total);
}

/** Decodes a file one piece at a time. A piece is only returned after its own checksum and length were right. */
export async function* iterateZstdPieces(source: StoredBytesSource): AsyncGenerator<Buffer> {
  for (const { offset, length, decodedLength } of await readZstdPieces(source)) {
    const stored = await readRange(source, offset, offset + length);
    yield requireDecodedLength(await decompressAsync(stored, decodeOptions(stored, decodedLength)), decodedLength);
  }
}
