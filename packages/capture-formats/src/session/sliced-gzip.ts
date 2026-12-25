import { deflateRawSync } from "node:zlib";
import { isGzip } from "./framing";

const FIXED_HEADER_BYTES = 10;
const EXTRA_LENGTH_BYTES = 2;
const TRAILER_BYTES = 8;
const FLAG_EXTRA = 4;
const DEFLATE = 8;
const OS_UNKNOWN = 255;
const SUBFIELD_HEADER_BYTES = 4;
const MEMBER_FIELD = "RM";
const MEMBER_FIELD_BYTES = 4;
const TOTAL_FIELD = "RL";
const TOTAL_FIELD_BYTES = 8;

/** Enough leading bytes to hold every header `encodeGzipMember` writes. */
export const SLICED_GZIP_HEADER_BYTES = 64;

export interface GzipMember {
  readonly offset: number;
  readonly length: number;
  readonly decodedOffset: number;
  readonly decodedLength: number;
}

function subfield(id: string, value: Buffer): Buffer {
  const header = Buffer.alloc(SUBFIELD_HEADER_BYTES);
  header.write(id, 0, "latin1");
  header.writeUInt16LE(value.length, 2);
  return Buffer.concat([header, value]);
}

/** One gzip member that records its own stored length; the first member of a file also records the file's decoded length. */
export function encodeGzipMember(decoded: Uint8Array, fileDecodedLength?: number): Buffer {
  const body = deflateRawSync(decoded);
  const storedLength = Buffer.alloc(MEMBER_FIELD_BYTES);
  const fields = [subfield(MEMBER_FIELD, storedLength)];
  if (fileDecodedLength !== undefined) {
    const total = Buffer.alloc(TOTAL_FIELD_BYTES);
    total.writeBigUInt64LE(BigInt(fileDecodedLength));
    fields.push(subfield(TOTAL_FIELD, total));
  }
  const extra = Buffer.concat(fields);
  const header = Buffer.alloc(FIXED_HEADER_BYTES + EXTRA_LENGTH_BYTES);
  header.set([0x1f, 0x8b, DEFLATE, FLAG_EXTRA]);
  header[9] = OS_UNKNOWN;
  header.writeUInt16LE(extra.length, FIXED_HEADER_BYTES);
  const trailer = Buffer.alloc(TRAILER_BYTES);
  trailer.writeUInt32LE(Bun.hash.crc32(decoded), 0);
  trailer.writeUInt32LE(decoded.byteLength, 4);
  const member = Buffer.concat([header, extra, body, trailer]);
  member.writeUInt32LE(member.length, header.length + SUBFIELD_HEADER_BYTES);
  return member;
}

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
export function locateGzipMembers(stored: Buffer): GzipMember[] | null {
  const total = readSlicedDecodedLength(stored);
  if (total === null) return null;
  const members: GzipMember[] = [];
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
