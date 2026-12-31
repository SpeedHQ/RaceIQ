import { open, type FileHandle } from "node:fs/promises";
import { checksum } from "@raceiq/shared/platform/runtime/checksum";
import { encodeZstdHeader, encodeZstdPiece, encodeZstdTrailer, iterateZstdPieces, type PieceLengths } from "./zstd-pieces";

/** Decoded bytes per piece of a file that is only read from start to end. */
export const STREAMED_PIECE_BYTES = 4 * 1024 * 1024;

interface WrittenPiece extends PieceLengths {
  readonly checksum: bigint;
}

interface WrittenPieces {
  readonly pieces: readonly WrittenPiece[];
  readonly storedBytes: number;
}

export async function writeFully(file: FileHandle, bytes: Uint8Array): Promise<void> {
  for (let written = 0; written < bytes.length;) {
    written += (await file.write(bytes, written, bytes.length - written)).bytesWritten;
  }
}

/** Regroups a stream into pieces of `STREAMED_PIECE_BYTES`. Each piece is only valid until the next one is asked for. */
export async function* cutStreamedPieces(source: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const piece = Buffer.allocUnsafe(STREAMED_PIECE_BYTES);
  let filled = 0;
  for await (const chunk of source) {
    for (let offset = 0; offset < chunk.length;) {
      const part = chunk.subarray(offset, offset + piece.length - filled);
      piece.set(part, filled);
      offset += part.length;
      filled += part.length;
      if (filled < piece.length) continue;
      yield piece;
      filled = 0;
    }
  }
  if (filled > 0) yield piece.subarray(0, filled);
}

async function writePieces(
  file: FileHandle, decodedLength: number, source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, onPiece: () => void,
): Promise<WrittenPieces> {
  const header = encodeZstdHeader(decodedLength);
  await writeFully(file, header);
  const pieces: WrittenPiece[] = [];
  let decodedBytes = 0;
  let storedBytes = header.length;
  for await (const decoded of source) {
    onPiece();
    const stored = await encodeZstdPiece(decoded);
    pieces.push({ length: stored.length, decodedLength: decoded.length, checksum: checksum(decoded) });
    await writeFully(file, stored);
    decodedBytes += decoded.length;
    storedBytes += stored.length;
  }
  if (decodedBytes !== decodedLength) throw new Error(`Recording has ${decodedBytes} bytes instead of ${decodedLength}`);
  const trailer = encodeZstdTrailer(header, pieces);
  await writeFully(file, trailer);
  return { pieces, storedBytes: storedBytes + trailer.length };
}

async function verifyPieces(path: string, expected: readonly WrittenPiece[], onPiece: () => void): Promise<void> {
  let verified = 0;
  for await (const decoded of iterateZstdPieces(Bun.file(path))) {
    onPiece();
    const piece = expected[verified++];
    if (!piece || decoded.length !== piece.decodedLength || checksum(decoded) !== piece.checksum) {
      throw new Error("Compressed capture file does not decode to its source");
    }
  }
  if (verified !== expected.length) throw new Error("Compressed capture file does not decode to its source");
}

/**
 * Compresses each piece into a new file at `path`, flushes it, then reads it back and compares every piece with what
 * was given. `onPiece` runs for each piece written and read back, and stops the work by throwing. Returns the stored
 * length. The caller removes the file when this rejects.
 */
export async function writeVerifiedZstd(
  path: string, decodedLength: number, source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, onPiece: () => void = () => {},
): Promise<number> {
  const file = await open(path, "wx");
  let written: WrittenPieces;
  try {
    written = await writePieces(file, decodedLength, source, onPiece);
    await file.sync();
  } finally {
    await file.close();
  }
  await verifyPieces(path, written.pieces, onPiece);
  return written.storedBytes;
}
