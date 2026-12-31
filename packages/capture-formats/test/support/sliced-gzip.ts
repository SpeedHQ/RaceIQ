import { deflateRawSync } from "node:zlib";

function subfield(id: string, value: Buffer): Buffer {
  const header = Buffer.alloc(4);
  header.write(id, 0, "latin1");
  header.writeUInt16LE(value.length, 2);
  return Buffer.concat([header, value]);
}

function encodeMember(decoded: Uint8Array, fileDecodedLength: number | null): Buffer {
  const body = deflateRawSync(decoded);
  const fields = [subfield("RM", Buffer.alloc(4))];
  if (fileDecodedLength !== null) {
    const total = Buffer.alloc(8);
    total.writeBigUInt64LE(BigInt(fileDecodedLength));
    fields.push(subfield("RL", total));
  }
  const extra = Buffer.concat(fields);
  const header = Buffer.from([0x1f, 0x8b, 8, 4, 0, 0, 0, 0, 0, 255, 0, 0]);
  header.writeUInt16LE(extra.length, 10);
  const trailer = Buffer.alloc(8);
  trailer.writeUInt32LE(Bun.hash.crc32(decoded), 0);
  trailer.writeUInt32LE(decoded.byteLength, 4);
  const member = Buffer.concat([header, extra, body, trailer]);
  member.writeUInt32LE(member.length, header.length + 4);
  return member;
}

/** A lap file as RaceIQ stored it before zstd: one gzip member per slice, cut at these decoded offsets. */
export function encodeSlicedGzip(decoded: Buffer, cuts: readonly number[]): Buffer {
  const starts = [0, ...cuts];
  return Buffer.concat(starts.map((start, slice) =>
    encodeMember(decoded.subarray(start, starts[slice + 1] ?? decoded.length), slice === 0 ? decoded.length : null)));
}
