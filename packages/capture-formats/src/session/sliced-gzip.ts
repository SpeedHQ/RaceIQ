import { isGzip } from "./framing";
import type { StoredPiece } from "./zstd-pieces";

const FIXED_HEADER_BYTES = 10;
const EXTRA_LENGTH_BYTES = 2;
const TRAILER_BYTES = 8;
const FLAG_EXTRA = 4;
const SUBFIELD_HEADER_BYTES = 4;
const MEMBER_FIELD = "RM";
const MEMBER_FIELD_BYTES = 4;
const TOTAL_FIELD = "RL";
const TOTAL_FIELD_BYTES = 8;

/**
 * Older versions stored a lap as several gzip members, each with its own stored length in the header, and the decoded
 * length of the file in the first one. This many leading bytes hold any such header.
 */
export const SLICED_GZIP_HEADER_BYTES = 64;

function readSubfield(bytes: Buffer, memberOffset: number, id: string, length: number): Buffer | null {
  const extraStart = memberOffset + FIXED_HEADER_BYTES + EXTRA_LENGTH_BYTES;
  if (extraStart > bytes.length || !isGzip(bytes.subarray(memberOffset)) || (bytes[memberOffset + 3]! & FLAG_EXTRA) === 0) return null;
  const extraEnd = extraStart + bytes.readUInt16LE(memberOffset + FIXED_HEADER_BYTES);
  for (let offset = extraStart; offset + SUBFIELD_HEADER_BYTES <= Math.min(extraEnd, bytes.length);) {
    const valueStart = offset + SUBFIELD_HEADER_BYTES;
    const valueEnd = valueStart + bytes.readUInt16LE(offset + 2);
    if (valueEnd > extraEnd || valueEnd > bytes.length) return null;
    if (bytes.toString("latin1", offset, offset + 2) === id && valueEnd - valueStart === length) return bytes.subarray(valueStart, valueEnd);
    offset = valueEnd;
  }
  return null;
}

/** Decoded length of the whole file from its first gzip header, or null when the file was not written in slices. */
export function readSlicedDecodedLength(header: Buffer): number | null {
  const field = readSubfield(header, 0, TOTAL_FIELD, TOTAL_FIELD_BYTES);
  return field ? Number(field.readBigUInt64LE()) : null;
}

/** Locates every member of a sliced file, or returns null when the file was not written in slices. */
export function locateGzipMembers(stored: Buffer): StoredPiece[] | null {
  const total = readSlicedDecodedLength(stored);
  if (total === null) return null;
  const members: StoredPiece[] = [];
  let offset = 0;
  let decodedOffset = 0;
  while (offset < stored.length) {
    const length = readSubfield(stored, offset, MEMBER_FIELD, MEMBER_FIELD_BYTES)?.readUInt32LE() ?? 0;
    if (length <= FIXED_HEADER_BYTES + EXTRA_LENGTH_BYTES + TRAILER_BYTES || offset + length > stored.length) return null;
    const decodedLength = stored.readUInt32LE(offset + length - 4);
    members.push({ offset, length, decodedOffset, decodedLength });
    offset += length;
    decodedOffset += decodedLength;
  }
  return decodedOffset === total ? members : null;
}
