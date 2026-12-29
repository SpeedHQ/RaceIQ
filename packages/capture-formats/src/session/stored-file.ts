import { open } from "node:fs/promises";
import { isCompactCapture } from "./compact-format";
import { isCompactCaptureFile, iterateCompactCaptureBytes, readCompactCaptureIndex } from "./compact-reader";
import { isGzip } from "./framing";
import { readSlicedDecodedLength, SLICED_GZIP_HEADER_BYTES } from "./sliced-gzip";

const GZIP_TRAILER_BYTES = 4;
const UINT32_RANGE = 2 ** 32;

/** Capture files keep their `.bin` name when gzipped in place, so only the leading bytes identify the encoding. */
export async function isGzipFile(path: string): Promise<boolean> {
  return isGzip(await Bun.file(path).slice(0, 2).bytes());
}

/** Whether a capture file, stored plain, gzipped in place or compact, holds exactly `byteLength` decoded bytes. */
export async function storedFileHasDecodedLength(path: string, byteLength: number): Promise<boolean> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const header = Buffer.alloc(SLICED_GZIP_HEADER_BYTES);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    if (isCompactCapture(header)) return (await readCompactCaptureIndex(Bun.file(path))).sourceByteLength === byteLength;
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

/** Streams decoded bytes. `DecompressionStream` measured 3-5x faster than `createGunzip` on Bun 1.5. */
export async function* readStoredFile(path: string): AsyncGenerator<Uint8Array> {
  const file = Bun.file(path);
  if (await isCompactCaptureFile(file)) {
    yield* iterateCompactCaptureBytes(file);
    return;
  }
  const compressed = await isGzipFile(path);
  const stored = file.stream();
  const decoded = compressed
    ? stored.pipeThrough(new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)
    : stored;
  const reader = decoded.getReader();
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
