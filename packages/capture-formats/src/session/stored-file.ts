import { open } from "node:fs/promises";
import { isCompactCapture } from "./compact-format";
import { iterateCompactCaptureBytes, readCompactCaptureIndex } from "./compact-reader";
import { decompressIfGzipSync, gunzipBufferSync, isGzip } from "./framing";
import { MAX_DECOMPRESSED_CAPTURE_BYTES } from "./limits";
import { readSlicedDecodedLength, SLICED_GZIP_HEADER_BYTES } from "./sliced-gzip";
import { DamagedZstdError, decodeZstdPiece, decodeZstdPieces, isZstdPieces, iterateZstdPieces, readZstdDecodedLength, readZstdPieces, type StoredBytesSource } from "./zstd-pieces";

const ENCODING_PREFIX_BYTES = 16;
const GZIP_TRAILER_BYTES = 4;
const UINT32_RANGE = 2 ** 32;

export type StoredEncoding = "identity" | "gzip" | "zstd" | "compact";

/** Capture files keep their `.bin` name when compressed in place, so only the leading bytes identify the encoding. */
export function detectStoredEncoding(leadingBytes: Uint8Array): StoredEncoding {
  if (isZstdPieces(leadingBytes)) return "zstd";
  if (isGzip(leadingBytes)) return "gzip";
  return isCompactCapture(leadingBytes) ? "compact" : "identity";
}

export async function readStoredEncoding(path: string): Promise<StoredEncoding> {
  return detectStoredEncoding(await Bun.file(path).slice(0, ENCODING_PREFIX_BYTES).bytes());
}

/** Decodes a plain, gzipped or zstd file in memory. */
export function decodeStoredBytes(stored: Buffer, maxOutputLength = MAX_DECOMPRESSED_CAPTURE_BYTES): Buffer {
  return isZstdPieces(stored) ? decodeZstdPieces(stored, maxOutputLength) : decompressIfGzipSync(stored, maxOutputLength);
}

/** Decodes one piece of a file that older versions stored as gzip members, or this one as zstd frames. */
export function decodeStoredPiece(stored: Buffer, decodedLength: number): Buffer {
  if (!isGzip(stored)) return decodeZstdPiece(stored, decodedLength);
  const decoded = gunzipBufferSync(stored, Math.max(1, decodedLength));
  if (decoded.length !== decodedLength) throw new Error("Gzip member does not have its recorded length");
  return decoded;
}

/** A file that was cut off keeps its header, so the piece table at its end must be there as well. */
async function zstdFileHasDecodedLength(path: string, header: Buffer, byteLength: number): Promise<boolean> {
  try {
    await readZstdPieces(Bun.file(path));
    return readZstdDecodedLength(header) === byteLength;
  } catch (error) {
    if (error instanceof DamagedZstdError) return false;
    throw error;
  }
}

/** Whether a capture file, in any stored encoding, holds exactly `byteLength` decoded bytes. */
export async function storedFileHasDecodedLength(path: string, byteLength: number): Promise<boolean> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const header = Buffer.alloc(SLICED_GZIP_HEADER_BYTES);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    if (isCompactCapture(header)) return (await readCompactCaptureIndex(Bun.file(path))).sourceByteLength === byteLength;
    if (isZstdPieces(header)) return await zstdFileHasDecodedLength(path, header, byteLength);
    if (!isGzip(header)) return size === byteLength;
    // The trailer of a sliced file describes only its last member.
    const slicedLength = readSlicedDecodedLength(header.subarray(0, bytesRead));
    if (slicedLength !== null) return slicedLength === byteLength;
    if (size < GZIP_TRAILER_BYTES) return false;
    const trailer = Buffer.alloc(GZIP_TRAILER_BYTES);
    await file.read(trailer, 0, trailer.length, size - GZIP_TRAILER_BYTES);
    // Gzip records the decoded length modulo 2^32.
    return trailer.readUInt32LE(0) === byteLength % UINT32_RANGE;
  } finally {
    await file.close();
  }
}

export function streamFromIterable(iterable: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array> {
  const iterator = iterable[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await iterator.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    async cancel() { await iterator.return?.(); },
  }, { highWaterMark: 0 });
}

/**
 * Decoded bytes of a plain, gzipped or zstd file. `DecompressionStream` measured 3-5x faster than `createGunzip` on
 * Bun 1.5.
 */
export async function openStoredStream(file: StoredBytesSource & { stream(): ReadableStream<Uint8Array> }): Promise<ReadableStream<Uint8Array>> {
  const encoding = detectStoredEncoding(new Uint8Array(await file.slice(0, ENCODING_PREFIX_BYTES).arrayBuffer()));
  if (encoding === "zstd") return streamFromIterable(iterateZstdPieces(file));
  if (encoding !== "gzip") return file.stream();
  return file.stream().pipeThrough(new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
}

/** Streams the decoded bytes of a capture file in any stored encoding. */
export async function* readStoredFile(path: string): AsyncGenerator<Uint8Array> {
  const file = Bun.file(path);
  const encoding = await readStoredEncoding(path);
  if (encoding === "compact") {
    yield* iterateCompactCaptureBytes(file);
    return;
  }
  if (encoding === "zstd") {
    yield* iterateZstdPieces(file);
    return;
  }
  const reader = (await openStoredStream(file)).getReader();
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) return;
      yield next.value;
    }
  } finally {
    try { await reader.cancel(); }
    finally { reader.releaseLock(); }
  }
}
