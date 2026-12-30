import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { decodeStoredBytes, decodeStoredPiece, readStoredEncoding, readStoredFile, storedFileHasDecodedLength } from "@raceiq/capture-formats/session/stored-file";
import {
  encodeZstdHeader, encodeZstdPiece, encodeZstdTrailer, locateZstdPieces, readZstdDecodedLength, readZstdPieces, ZSTD_HEADER_BYTES,
} from "@raceiq/capture-formats/session/zstd-pieces";
import { cutStreamedPieces, STREAMED_PIECE_BYTES, writeVerifiedZstd } from "@raceiq/capture-formats/session/zstd-writer";

const slices = [Buffer.from("first slice ".repeat(200)), Buffer.from("second slice ".repeat(50)), Buffer.from("last")];
const decoded = Buffer.concat(slices);
const NOISE_SEED = 7;

let directory: string;
let path: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "raceiq-zstd-pieces-"));
  path = join(directory, "lap.bin");
});
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

function noise(length: number): Buffer {
  const bytes = Buffer.alloc(length);
  let state = NOISE_SEED;
  for (let index = 0; index < length; index++) {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    bytes[index] = state >>> 24;
  }
  return bytes;
}

async function* inChunks(bytes: Buffer, chunkLength: number): AsyncGenerator<Uint8Array> {
  for (let offset = 0; offset < bytes.length; offset += chunkLength) yield bytes.subarray(offset, offset + chunkLength);
}

async function readAll(file = path): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of readStoredFile(file)) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function writeSlices(): Promise<Buffer> {
  await writeVerifiedZstd(path, decoded.length, slices);
  return readFileSync(path);
}

describe("a recording stored in zstd pieces", () => {
  test("is decoded to the original bytes by a standard zstd reader", async () => {
    expect(zstdDecompressSync(await writeSlices())).toEqual(decoded);
  });

  test("lets each piece be found from the file alone and decoded on its own", async () => {
    const stored = await writeSlices();
    const pieces = await readZstdPieces(Bun.file(path));
    expect(locateZstdPieces(stored)).toEqual(pieces);
    expect(pieces[0]!.offset).toBe(ZSTD_HEADER_BYTES);
    expect(pieces.map(({ decodedOffset }) => decodedOffset)).toEqual([0, slices[0]!.length, slices[0]!.length + slices[1]!.length]);
    for (const [index, { offset, length, decodedLength }] of pieces.entries()) {
      expect(decodeStoredPiece(stored.subarray(offset, offset + length), decodedLength)).toEqual(slices[index]!);
    }
  });

  test("is recognised by its leading bytes and checked against its decoded length", async () => {
    await writeSlices();
    expect(await readStoredEncoding(path)).toBe("zstd");
    expect(await storedFileHasDecodedLength(path, decoded.length)).toBe(true);
    expect(await storedFileHasDecodedLength(path, decoded.length + 1)).toBe(false);
  });

  test("refuses to unpack more than the caller allows", async () => {
    const stored = await writeSlices();
    expect(decodeStoredBytes(stored, decoded.length)).toEqual(decoded);
    expect(() => decodeStoredBytes(stored, decoded.length - 1)).toThrow();
  });

  for (const [name, bytes] of [
    ["an empty file", Buffer.alloc(0)],
    ["one byte", Buffer.from([1])],
    ["exactly one piece", Buffer.alloc(STREAMED_PIECE_BYTES, 3)],
    ["incompressible bytes over several pieces", noise(2 * STREAMED_PIECE_BYTES + 5)],
  ] as const) {
    test(`keeps ${name} when it is cut from a stream`, async () => {
      const storedBytes = await writeVerifiedZstd(path, bytes.length, cutStreamedPieces(inChunks(bytes, 1_000_003)));
      const stored = readFileSync(path);
      expect(stored.length).toBe(storedBytes);
      expect(locateZstdPieces(stored)).toHaveLength(Math.ceil(bytes.length / STREAMED_PIECE_BYTES));
      expect(await storedFileHasDecodedLength(path, bytes.length)).toBe(true);
      expect((await readAll()).equals(bytes)).toBe(true);
      expect(decodeStoredBytes(stored).equals(bytes)).toBe(true);
    });
  }

  test("records a decoded length above 4 GiB", async () => {
    const pieceLength = 3_000_000_000;
    const header = encodeZstdHeader(2 * pieceLength);
    expect(readZstdDecodedLength(header)).toBe(2 * pieceLength);
    const piece = await encodeZstdPiece(slices[2]!);
    const lengths = { length: piece.length, decodedLength: pieceLength };
    await writeFile(path, Buffer.concat([header, piece, piece, encodeZstdTrailer(header, [lengths, lengths])]));
    expect((await readZstdPieces(Bun.file(path)))[1]!.decodedOffset).toBe(pieceLength);
    expect(await storedFileHasDecodedLength(path, 2 * pieceLength)).toBe(true);
    expect(await storedFileHasDecodedLength(path, 2 * pieceLength - 2 ** 32)).toBe(false);
  });
});

describe("damage", () => {
  async function expectRejected(bytes: Buffer): Promise<void> {
    await writeFile(path, bytes);
    await expect(readAll()).rejects.toThrow();
    expect(() => decodeStoredBytes(bytes)).toThrow();
  }

  test("a file cut off anywhere is rejected, also exactly between two pieces", async () => {
    const stored = await writeSlices();
    const pieces = locateZstdPieces(stored);
    const ends = pieces.map(({ offset, length }) => offset + length);
    // A standard reader accepts these prefixes as complete files, so only the piece table shows the loss.
    expect(zstdDecompressSync(stored.subarray(0, ends[0]))).toEqual(slices[0]!);
    for (const end of [ZSTD_HEADER_BYTES, ...ends, ends[1]! + 5, stored.length - 1]) {
      await expectRejected(stored.subarray(0, end));
      expect(await storedFileHasDecodedLength(path, decoded.length)).toBe(false);
    }
  });

  test("a file that lost or gained a piece is rejected", async () => {
    const stored = await writeSlices();
    const [, second, last] = locateZstdPieces(stored);
    const secondPiece = stored.subarray(second!.offset, last!.offset);
    await expectRejected(Buffer.concat([stored.subarray(0, second!.offset), stored.subarray(last!.offset)]));
    await expectRejected(Buffer.concat([stored.subarray(0, last!.offset), secondPiece, stored.subarray(last!.offset)]));
  });

  test("a changed byte in the header, a piece or the piece table is never returned as data", async () => {
    const stored = await writeSlices();
    const last = locateZstdPieces(stored).at(-1)!;
    const tableStart = last.offset + last.length;
    for (const offset of [16, last.offset + last.length - 1, tableStart, tableStart + 8, stored.length - 16, stored.length - 8, stored.length - 1]) {
      const damaged = Buffer.from(stored);
      damaged[offset]! ^= 0x01;
      await expectRejected(damaged);
    }
  });

  test("two pieces that changed places are rejected", async () => {
    const pieces = [await encodeZstdPiece(slices[0]!), await encodeZstdPiece(slices[1]!)];
    const header = encodeZstdHeader(slices[0]!.length + slices[1]!.length);
    const trailer = encodeZstdTrailer(header, pieces.map((piece, index) => ({ length: piece.length, decodedLength: slices[index]!.length })));
    await expectRejected(Buffer.concat([header, pieces[1]!, pieces[0]!, trailer]));
  });

  test("a trailer from a file with another decoded length is rejected", async () => {
    const stored = await writeSlices();
    const other = Buffer.from(stored);
    encodeZstdHeader(decoded.length + 1).copy(other);
    await expectRejected(other);
    expect(await storedFileHasDecodedLength(path, decoded.length + 1)).toBe(false);
  });
});

describe("writing", () => {
  test("rejects a source that is shorter or longer than announced", async () => {
    await expect(writeVerifiedZstd(path, decoded.length + 1, slices)).rejects.toThrow("instead of");
    await expect(writeVerifiedZstd(join(directory, "longer.bin"), decoded.length - 1, slices)).rejects.toThrow("instead of");
  });

  test("never overwrites an existing file", async () => {
    await writeFile(path, "someone else's file");
    await expect(writeVerifiedZstd(path, decoded.length, slices)).rejects.toThrow();
    expect(readFileSync(path, "utf8")).toBe("someone else's file");
  });

  test("notices when the file on disk differs from the source", async () => {
    let calls = 0;
    const damageBeforeReadingBack = (): void => {
      // The first call after every slice was written happens once the first one was read back.
      if (++calls !== slices.length + 1) return;
      const stored = readFileSync(path);
      const { offset, length } = locateZstdPieces(stored)[1]!;
      stored.fill(0, offset + length - 6, offset + length);
      writeFileSync(path, stored);
    };
    await expect(writeVerifiedZstd(path, decoded.length, slices, damageBeforeReadingBack)).rejects.toThrow();
    expect(calls).toBe(slices.length + 1);
  });
});
