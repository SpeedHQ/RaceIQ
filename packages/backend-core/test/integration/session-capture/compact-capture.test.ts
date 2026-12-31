import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { encodeAccBroadcastCaptureRecord } from "@raceiq/capture-formats/acc/broadcast-capture";
import { iterateCompactCaptureChunks, readCompactCaptureIndex } from "@raceiq/capture-formats/session/compact-reader";
import { CompactCaptureEncoder, writeCompactCaptureFile } from "@raceiq/capture-formats/session/compact-writer";
import {
  encodeFrameLength, encodeMetaFrame, encodeParserBootstrapFrame, encodeSegmentBoundaryFrame, encodeSegmentContextEndFrame, encodeSegmentContextFrame,
  encodeSparseCaptureFormatFrame, META_FRAME_MAGIC, type SessionCaptureRecord,
} from "@raceiq/capture-formats/session/framing";
import { SparseCaptureEncoder } from "@raceiq/capture-formats/session/sparse-recorder";
import { readStoredFile, storedFileHasDecodedLength } from "@raceiq/capture-formats/session/stored-file";
import {
  isSparseCaptureFile, iterateOriginalCapturePartRecords, iterateSessionCaptureRecordsFromSource, loadSessionSource, setCaptureFileFactoryForTest, type SessionCapturePart, type SessionCaptureSource,
} from "@raceiq/backend-core/session-capture/source-loader";

const TOTAL_FRAMES = 4321;
const PACKET_LENGTHS: readonly (readonly [id: number, length: number])[] = [
  [0, 1349], [1, 753], [2, 1285], [3, 45], [6, 1352], [7, 1239], [13, 237], [99, 61], [200, 30],
];

const directories: string[] = [];
afterEach(() => {
  setCaptureFileFactoryForTest(null);
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "raceiq-compact-"));
  directories.push(directory);
  return directory;
}

function randomBytes(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state / 2 ** 32 * below);
  };
}

function captureSource(rawFile: string): SessionCaptureSource {
  return { rawFile, source: null, gameId: "f1-2025", carId: "", trackId: "" };
}

/** F1 packets of both years whose values change a little from one to the next, as the game sends them. */
function* packets(count: number, random: (below: number) => number): Generator<Buffer> {
  const latest = new Map<string, Buffer>();
  for (let index = 0; index < count; index++) {
    const [id, length] = PACKET_LENGTHS[random(PACKET_LENGTHS.length)]!;
    const year = index % 1000 < 500 ? 2025 : 2026;
    // Short runs of one packet type give the sparse recorder deltas to write.
    const repeats = id === 13 ? 3 : 1;
    for (let repeat = 0; repeat < repeats; repeat++) {
      const packet = Buffer.from(latest.get(`${year}:${id}`) ?? Buffer.alloc(length));
      packet.writeUInt16LE(year, 0);
      packet[6] = id;
      packet.writeUInt32LE(index, 23);
      for (let change = 0; change < 6; change++) packet[29 + random(length - 29)] = random(256);
      packet[length - 1] = random(256);
      latest.set(`${year}:${id}`, packet);
      yield packet;
    }
  }
}

function metadataRecord(payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32LE(META_FRAME_MAGIC, 0);
  header.writeUInt32LE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

/** A sparse capture as the recorder writes it, with every kind of record between its frames. */
function sparseCapture(packetCount: number, { unknownMetadata = false } = {}): Buffer {
  const random = randomBytes(packetCount);
  const encoder = new SparseCaptureEncoder("f1-2025");
  const parts = [encodeMetaFrame(TOTAL_FRAMES), encodeSparseCaptureFormatFrame()];
  let offset = parts[0]!.length + parts[1]!.length;
  const push = (...bytes: Buffer[]) => {
    parts.push(...bytes);
    for (const part of bytes) offset += part.length;
  };
  const between: Buffer[] = [
    encodeParserBootstrapFrame("f1-2025", Buffer.from("parser state")),
    encodeSegmentContextFrame(),
    encodeSegmentContextEndFrame(),
    encodeSegmentBoundaryFrame(),
    encodeSparseCaptureFormatFrame(),
    encodeAccBroadcastCaptureRecord({ frameReceivedAtMs: 1000, events: [{ sequence: 1, receivedAtMs: 999, kind: "datagram", payload: Buffer.from("event") }] }),
    metadataRecord(Buffer.from("ACCB broken")),
    ...(unknownMetadata ? [metadataRecord(Buffer.from("other data"))] : []),
  ];
  let time = 1_776_000_000_000;
  let index = 0;
  for (const packet of packets(packetCount, random)) {
    if (index % 97 === 50) {
      push(between[Math.floor(index / 97) % between.length]!);
      encoder.reset();
    }
    // Clocks can jump back or far ahead, and part of a capture can be without times.
    time += index % 700 === 699 ? -5000 : index % 1500 === 1499 ? 2 ** 40 : random(20);
    const payload = encoder.encode(packet, offset);
    push(encodeFrameLength(payload.length, index % 1200 < 800 ? time : undefined), payload);
    index++;
  }
  push(encodeFrameLength(3), Buffer.from([1, 2, 3]), encodeFrameLength(0), encodeSparseCaptureFormatFrame());
  return Buffer.concat(parts);
}

async function collect(records: AsyncIterable<SessionCaptureRecord>): Promise<SessionCaptureRecord[]> {
  const collected: SessionCaptureRecord[] = [];
  for await (const record of records) collected.push(record);
  return collected;
}

type ReadOptions = Parameters<typeof iterateSessionCaptureRecordsFromSource>[1];
const read = (path: string, options?: ReadOptions) => collect(iterateSessionCaptureRecordsFromSource(captureSource(path), options));

async function storeBoth(bytes: Buffer): Promise<{ original: string; compact: string; records: SessionCaptureRecord[] }> {
  const directory = temporaryDirectory();
  const original = join(directory, "original.bin");
  const compact = join(directory, "compact.bin");
  writeFileSync(original, bytes);
  const records = await read(original);
  await writeCompactCaptureFile(compact, records, { sourceByteLength: bytes.length, totalFrames: TOTAL_FRAMES });
  return { original, compact, records };
}

describe("a compact copy of a capture", () => {
  test("reads as the original in every way captures are read", async () => {
    const bytes = sparseCapture(9000, { unknownMetadata: true });
    const { original, compact, records } = await storeBoth(bytes);

    expect(new Set(records.map(({ kind }) => kind))).toEqual(new Set([
      "frame", "segment-boundary", "segment-context", "segment-context-end", "parser-bootstrap", "acc-broadcast", "acc-broadcast-malformed", "metadata",
    ]));
    expect(records.some((record) => record.kind === "frame" && record.endOffset - record.offset < record.frame.length)).toBeTrue();
    expect((await readCompactCaptureIndex(Bun.file(compact))).chunks.length).toBeGreaterThan(2);
    expect(await read(compact)).toEqual(records);

    expect(await isSparseCaptureFile(compact)).toBeTrue();
    expect(await storedFileHasDecodedLength(compact, bytes.length)).toBeTrue();
    expect(await storedFileHasDecodedLength(compact, bytes.length - 1)).toBeFalse();
    expect(Buffer.concat(await Array.fromAsync(readStoredFile(compact))).equals(bytes)).toBeTrue();
    const loaded = await loadSessionSource(captureSource(compact));
    expect(loaded.kind === "capture" && loaded.buffer.equals(bytes)).toBeTrue();

    const failure = await read(original, { strict: true }).catch(String);
    expect(failure).toContain("Unknown capture metadata");
    expect(await read(compact, { strict: true }).catch(String)).toBe(failure);
  });

  test("starts at any offset without reading the chunks before it", async () => {
    const { compact, records } = await storeBoth(sparseCapture(12_000));
    const { chunks } = await readCompactCaptureIndex(Bun.file(compact));
    const ranges: number[] = [];
    setCaptureFileFactoryForTest((path) => {
      const file = Bun.file(path);
      return {
        size: file.size, lastModified: file.lastModified,
        slice: (start, end) => { ranges.push(start!); return file.slice(start, end); },
        stream: () => file.stream(), arrayBuffer: () => file.arrayBuffer(),
      };
    });
    const offsets = chunks.flatMap(({ sourceStart, sourceEnd }) => [sourceStart - 1, sourceStart, sourceStart + 1, sourceEnd - 1, sourceEnd]);
    for (let index = 0; index < records.length; index += 1511) offsets.push(records[index]!.offset);
    for (const fromOffset of offsets) {
      ranges.length = 0;
      const tail = await read(compact, { fromOffset });
      const start = chunks.find(({ sourceEnd }) => sourceEnd > fromOffset)?.sourceStart ?? Infinity;
      expect(tail).toEqual(records.filter(({ offset }) => offset >= start));
      const skipped = chunks.filter(({ sourceEnd }) => sourceEnd <= fromOffset).map(({ fileOffset }) => fileOffset);
      expect(ranges.filter((range) => skipped.includes(range))).toEqual([]);
    }
  });

  test("drops the same leading frames as the original", async () => {
    const { original, compact } = await storeBoth(sparseCapture(6000));
    for (const skipFrames of [1, 77, 3999, 4000, 5003, 1_000_000]) {
      expect(await read(compact, { skipFrames })).toEqual(await read(original, { skipFrames }));
    }
  });

  test("skips whole chunks of dropped frames", async () => {
    const encoder = new CompactCaptureEncoder();
    const parts: Buffer[] = [];
    const frame = Buffer.alloc(61, 1);
    for (let index = 0; index < 9000; index++) {
      frame.writeUInt32LE(index, 0);
      const chunk = encoder.append({ kind: "frame", offset: index * 65, endOffset: (index + 1) * 65, frame });
      if (chunk) parts.push(chunk);
    }
    parts.push(encoder.finish());
    let chunksRead = 0;
    const chunks = await Array.fromAsync(iterateCompactCaptureChunks(new Blob([new Uint8Array(Buffer.concat(parts))]), { skipFrames: 8500, beforeChunk: async () => { chunksRead++; } }));
    const rest = chunks.flatMap((records) => [...records]);
    expect(rest).toHaveLength(500);
    expect(rest[0]).toMatchObject({ kind: "frame", offset: 8500 * 65 });
    expect(chunksRead).toBe(1);
  });

  test("holds one packet, large packets and more packet types than one chunk can list", async () => {
    const oneRecord = async (frames: readonly Buffer[]) => {
      const bytes = Buffer.concat([encodeMetaFrame(TOTAL_FRAMES), encodeSparseCaptureFormatFrame(), ...frames.flatMap((frame) => [encodeFrameLength(frame.length), frame])]);
      const { compact, records } = await storeBoth(bytes);
      expect(records).toHaveLength(frames.length);
      expect(await read(compact)).toEqual(records);
      expect(Buffer.concat(await Array.fromAsync(readStoredFile(compact))).equals(bytes)).toBeTrue();
    };
    await oneRecord([Buffer.from("one packet")]);
    await oneRecord([Buffer.alloc(9 * 1024 * 1024 + 3, 7), Buffer.from("small"), Buffer.alloc(9 * 1024 * 1024 + 3, 9)]);
    await oneRecord(Array.from({ length: 700 }, (_, index) => Buffer.alloc(index + 1, index)));
  });
});

describe("a damaged compact capture", () => {
  async function smallCompact(): Promise<{ path: string; bytes: Buffer; records: SessionCaptureRecord[] }> {
    const { compact, records } = await storeBoth(sparseCapture(5000));
    return { path: compact, bytes: readFileSync(compact), records };
  }

  /** Reads until the error and checks that everything before it was right. */
  async function expectReadError(path: string, bytes: Buffer, records: readonly SessionCaptureRecord[]): Promise<string> {
    writeFileSync(path, bytes);
    const seen: SessionCaptureRecord[] = [];
    let failure: unknown;
    try {
      for await (const record of iterateSessionCaptureRecordsFromSource(captureSource(path))) seen.push(record);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect(Bun.deepEquals(seen, records.slice(0, seen.length))).toBeTrue();
    return String(failure);
  }

  test("fails to read wherever a byte changed or the file was cut", async () => {
    const { path, bytes, records } = await smallCompact();
    const positions = [0, 4, 8, 12, 16, 40, 75, 76, bytes.length - 1, bytes.length - 5, bytes.length - 9, bytes.length - 24, bytes.length - 30];
    for (let at = 100; at < bytes.length; at += Math.ceil(bytes.length / 40)) positions.push(at);
    for (const position of positions) {
      const damaged = Buffer.from(bytes);
      damaged[position]! ^= 0x41;
      await expectReadError(path, damaged, records);
      if (position > 8) await expectReadError(path, bytes.subarray(0, position), records);
    }
  });

  test("names an unknown file or chunk version", async () => {
    const { path, bytes, records } = await smallCompact();
    const newerFile = Buffer.from(bytes);
    newerFile.writeUInt32LE(2, 4);
    expect(await expectReadError(path, newerFile, records)).toContain("Unsupported compact capture version 2");
    const newerChunk = Buffer.from(bytes);
    newerChunk.writeUInt32LE(2, 12);
    expect(await expectReadError(path, newerChunk, records)).toContain("Unsupported compact capture chunk version 2");
  });

  test("rejects section sizes above the limit before decompressing", async () => {
    const { path, bytes, records } = await smallCompact();
    const { chunks } = await readCompactCaptureIndex(Bun.file(path));
    const { fileOffset, storedLength } = chunks[0]!;
    const oversized = Buffer.from(bytes);
    const chunk = oversized.subarray(fileOffset, fileOffset + storedLength);
    chunk.writeUInt32LE(0xfffffff0, 56);
    chunk.writeUInt32LE(crc32(chunk.subarray(68), crc32(chunk.subarray(0, 64))), 64);
    expect(await expectReadError(path, oversized, records)).toContain("size limit");
  });
});

describe("the original records of a capture part", () => {
  const parserState = Buffer.from("parser state");
  const parserBootstrapHash = createHash("sha256").update(parserState).digest("hex");
  const packet = Buffer.from([1, 2, 3]);
  function readPart(bytes: Buffer, expected: { recordCount: number; parserBootstrapHash: string }): Promise<SessionCaptureRecord[]> {
    const path = join(temporaryDirectory(), "part.bin");
    writeFileSync(path, bytes);
    return collect(iterateOriginalCapturePartRecords({ capture: { ...captureSource(path), captureFormatVersion: 1 }, chunk: expected as SessionCapturePart["chunk"] }));
  }

  test("leave out the parser context, and reject a changed context or a cut-off recording", async () => {
    const bytes = Buffer.concat([
      encodeMetaFrame(1), encodeParserBootstrapFrame("f1-2025", parserState), encodeFrameLength(packet.length), packet,
    ]);
    const records = await readPart(bytes, { recordCount: 1, parserBootstrapHash });
    expect(records.map((record) => record.kind === "frame" && record.frame.equals(packet))).toEqual([true]);
    await expect(readPart(bytes, { recordCount: 1, parserBootstrapHash: "0".repeat(64) })).rejects.toThrow("parser context is unavailable");
    await expect(readPart(bytes, { recordCount: 2, parserBootstrapHash })).rejects.toThrow("record coverage is incomplete");
    await expect(readPart(bytes.subarray(0, -1), { recordCount: 1, parserBootstrapHash })).rejects.toThrow("Truncated capture record");
  });
});

describe("writing a compact capture", () => {
  const frame = (offset: number): SessionCaptureRecord => ({ kind: "frame", offset, endOffset: offset + 14, frame: Buffer.alloc(10, 1) });

  test("rejects records out of order and leaves no file behind", async () => {
    const path = join(temporaryDirectory(), "compact.bin");
    await expect(writeCompactCaptureFile(path, [frame(100), frame(50)])).rejects.toThrow("out of order");
    expect(existsSync(path)).toBeFalse();
  });

  test("never replaces an existing file", async () => {
    const path = join(temporaryDirectory(), "compact.bin");
    writeFileSync(path, "kept");
    await expect(writeCompactCaptureFile(path, [frame(12)])).rejects.toThrow();
    expect(readFileSync(path, "utf8")).toBe("kept");
  });
});
