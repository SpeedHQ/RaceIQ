import { expect, test } from "bun:test";
import { LMU_SOURCE_FRAME_MAGIC, LMU_SOURCE_FRAME_V2_SIZE } from "@raceiq/capture-formats/lmu/frame-header";
import {
  encodeFrameLength,
  encodeMetaFrame,
  encodeParserBootstrapFrame,
  encodeSegmentBoundaryFrame,
  encodeSegmentContextEndFrame,
  encodeSegmentContextFrame,
  iterateSessionCaptureRecords,
  iterateSessionCaptureRecordsAsync,
  type SessionCaptureRecord,
} from "@raceiq/capture-formats/session/framing";
import { ACC_BROADCAST_CAPTURE_MAGIC } from "@raceiq/capture-formats/acc/broadcast-capture";
import { ACC_PACKED_MAGIC, packTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import { SparseCaptureEncoder } from "@raceiq/capture-formats/session/sparse-recorder";

async function* splitAtSmallBoundaries(bytes: Buffer): AsyncGenerator<Uint8Array> {
  const chunkSizes = [1, 2, 3, 7, 1024];
  for (let offset = 0, chunk = 0; offset < bytes.length; chunk++) {
    const size = Math.min(chunkSizes[chunk % chunkSizes.length]!, bytes.length - offset);
    yield bytes.subarray(offset, offset + size);
    offset += size;
  }
}

function lmuFrame(changedByte: number): Buffer {
  const frame = Buffer.alloc(LMU_SOURCE_FRAME_V2_SIZE);
  LMU_SOURCE_FRAME_MAGIC.copy(frame);
  frame.writeUInt16LE(2, 8);
  frame[frame.length - 1] = changedByte;
  return frame;
}

function encodeRecord(frame: Buffer, timestamp?: number): Buffer {
  return Buffer.concat([encodeFrameLength(frame.length, timestamp), frame]);
}

test("streaming capture decoder preserves offsets, timestamps, markers and sparse source frames", async () => {
  const header = encodeMetaFrame(4);
  const sparse = new SparseCaptureEncoder("lmu");
  const first = lmuFrame(0);
  const firstOffset = header.length;
  const firstEncoded = sparse.encode(first, firstOffset);
  const firstRecord = encodeRecord(firstEncoded, 10);
  const secondOffset = firstOffset + firstRecord.length;
  const second = lmuFrame(1);
  const secondEncoded = sparse.encode(second, secondOffset);
  expect(secondEncoded.length).toBeLessThan(second.length);
  const secondRecord = encodeRecord(secondEncoded, 20);
  const boundary = encodeSegmentBoundaryFrame();
  const thirdOffset = secondOffset + secondRecord.length + boundary.length;
  sparse.reset();
  const third = lmuFrame(2);
  const thirdRecord = encodeRecord(sparse.encode(third, thirdOffset));
  const bootstrap = encodeParserBootstrapFrame("ac-evo", Buffer.from([1, 2, 3]));
  const fourthOffset = thirdOffset + thirdRecord.length + encodeSegmentContextFrame().length +
    encodeSegmentContextEndFrame().length + bootstrap.length;
  sparse.requestCheckpoint();
  const fourth = lmuFrame(3);
  const fourthEncoded = sparse.encode(fourth, fourthOffset);
  const fourthRecord = encodeRecord(fourthEncoded, 40);
  const bytes = Buffer.concat([
    header,
    firstRecord,
    secondRecord,
    boundary,
    thirdRecord,
    encodeSegmentContextFrame(),
    encodeSegmentContextEndFrame(),
    bootstrap,
    fourthRecord,
  ]);

  const records: SessionCaptureRecord[] = [];
  for await (const record of iterateSessionCaptureRecordsAsync(splitAtSmallBoundaries(bytes))) records.push(record);

  expect(records.map((record) => record.kind)).toEqual([
    "frame",
    "frame",
    "segment-boundary",
    "frame",
    "segment-context",
    "segment-context-end",
    "parser-bootstrap",
    "frame",
  ]);
  const frames = records.filter((record) => record.kind === "frame");
  expect(frames.map((record) => record.offset)).toEqual([firstOffset, secondOffset, thirdOffset, fourthOffset]);
  expect(frames.map((record) => record.endOffset - record.offset)).toEqual([
    firstRecord.length, secondRecord.length, thirdRecord.length, fourthRecord.length,
  ]);
  expect(frames.map((record) => record.kind === "frame" ? record.frame : null)).toEqual([first, second, third, fourth]);
  expect(records.filter((record) => record.kind !== "frame").every((record) => record.endOffset > record.offset)).toBe(true);
  expect(frames.map((record) => record.kind === "frame" ? record.frameTimeMs : undefined)).toEqual([10, 20, undefined, 40]);
  expect(records.find((record) => record.kind === "parser-bootstrap")).toEqual({
    kind: "parser-bootstrap",
    offset: fourthOffset - bootstrap.length,
    endOffset: fourthOffset,
    gameId: "ac-evo",
    formatVersion: 1,
    payload: Buffer.from([1, 2, 3]),
  });
  expect([...iterateSessionCaptureRecords(bytes)].find((record) => record.kind === "parser-bootstrap")?.kind).toBe("parser-bootstrap");
});

test("streaming capture decoder rejects truncated records in strict mode", async () => {
  const frame = lmuFrame(0);
  const bytes = Buffer.concat([encodeMetaFrame(), encodeFrameLength(frame.length), frame.subarray(0, 8)]);
  const collect = async () => {
    const records: SessionCaptureRecord[] = [];
    for await (const record of iterateSessionCaptureRecordsAsync(splitAtSmallBoundaries(bytes), { strict: true })) records.push(record);
    return records;
  };

  await expect(collect()).rejects.toThrow("Truncated session capture record");
});
test("streaming framing rejects every truncated prefix, timestamp, payload and metadata position", async () => {
  const frame = lmuFrame(1);
  const sparse = new SparseCaptureEncoder("lmu");
  const checkpoint = encodeRecord(sparse.encode(lmuFrame(0), 8));
  const deltaOffset = 8 + checkpoint.length;
  const delta = encodeRecord(sparse.encode(frame, deltaOffset), 10);
  const cases = [
    encodeRecord(Buffer.from([1, 2, 3])),
    encodeRecord(Buffer.from([1, 2, 3]), 10),
    delta,
    encodeSegmentBoundaryFrame(),
    encodeParserBootstrapFrame("ac-evo", Buffer.from([1, 2, 3])),
  ];
  for (const encoded of cases) {
    for (let end = 1; end < encoded.length; end++) {
      const partial = Buffer.concat([encodeMetaFrame(), encoded.subarray(0, end)]);
      await expect((async () => {
        for await (const _record of iterateSessionCaptureRecordsAsync(splitAtSmallBoundaries(partial), { strict: true })) {}
      })()).rejects.toThrow("Truncated session capture record");
    }
  }
});

test("strict framing rejects every incomplete initial metadata header", async () => {
  const header = encodeMetaFrame();
  for (let end = 1; end < header.length; end++) {
    const partial = header.subarray(0, end);
    expect(() => [...iterateSessionCaptureRecords(partial, undefined, { strict: true })]).toThrow("Truncated session capture record");
    await expect((async () => {
      for await (const _record of iterateSessionCaptureRecordsAsync(splitAtSmallBoundaries(partial), { strict: true })) {}
    })()).rejects.toThrow("Truncated session capture record");
  }
});

test("a bootstrap without a recorder header is preserved by both decoders", async () => {
  const bootstrap = encodeParserBootstrapFrame("ac-evo", Buffer.from([1, 2, 3]));
  const sync = [...iterateSessionCaptureRecords(bootstrap)];
  const streamed: SessionCaptureRecord[] = [];
  for await (const record of iterateSessionCaptureRecordsAsync(splitAtSmallBoundaries(bootstrap))) streamed.push(record);
  expect(streamed).toEqual(sync);
  expect(sync).toEqual([{
    kind: "parser-bootstrap", gameId: "ac-evo", formatVersion: 1,
    offset: 0, endOffset: bootstrap.length, payload: Buffer.from([1, 2, 3]),
  }]);
});

test("non-strict framing stops at an oversized frame length like sync framing", async () => {
  const bad = Buffer.alloc(4);
  bad.writeUInt32LE(16 * 1024 * 1024 + 1, 0);
  const bytes = Buffer.concat([encodeRecord(lmuFrame(0)), bad]);
  const streamed: SessionCaptureRecord[] = [];
  for await (const record of iterateSessionCaptureRecordsAsync(splitAtSmallBoundaries(bytes), { strict: false })) streamed.push(record);
  expect(streamed).toEqual([...iterateSessionCaptureRecords(bytes, undefined, { strict: false })]);
  expect(streamed.filter((record) => record.kind === "frame")).toHaveLength(1);
});

test("strict framing preserves encoded empty payloads and timestamp zero", async () => {
  const bytes = Buffer.concat([
    encodeMetaFrame(3), encodeFrameLength(0), encodeFrameLength(0, 0), encodeRecord(Buffer.from([1])),
  ]);
  const streamed: SessionCaptureRecord[] = [];
  for await (const record of iterateSessionCaptureRecordsAsync(splitAtSmallBoundaries(bytes), { strict: true })) streamed.push(record);
  expect(streamed).toEqual([...iterateSessionCaptureRecords(bytes)]);
  expect(streamed.filter((record) => record.kind === "frame").map(({ frame, frameTimeMs }) => [frame, frameTimeMs]))
    .toEqual([[Buffer.alloc(0), undefined], [Buffer.alloc(0), 0], [Buffer.from([1]), undefined]]);
});

async function streamRecords(bytes: Buffer, strict: boolean): Promise<SessionCaptureRecord[]> {
  const streamed: SessionCaptureRecord[] = [];
  for await (const record of iterateSessionCaptureRecordsAsync(splitAtSmallBoundaries(bytes), { strict })) streamed.push(record);
  return streamed;
}

function meta(payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32LE(0xffffffff, 0);
  header.writeUInt32LE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

function uint32s(...values: number[]): Buffer {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => bytes.writeUInt32LE(value, index * 4));
  return bytes;
}

function deltaHeader(magic: "LMSD" | "KNSD" | "RQSD", distance: number): Buffer {
  return Buffer.concat([Buffer.from(magic), Buffer.alloc(magic === "RQSD" ? 1 : 0), uint32s(distance)]);
}

test("both decoders name the offset and reason of a sparse frame that cannot be decoded", async () => {
  const lmu = encodeRecord(lmuFrame(0));
  const kunos = encodeRecord(packTriplet(ACC_PACKED_MAGIC, 1, 1, Buffer.alloc(1), Buffer.alloc(1), Buffer.alloc(1)));
  const generic = encodeRecord(Buffer.alloc(324));
  const cases: [Buffer[], Buffer, string][] = [
    [[], deltaHeader("LMSD", 1), "Sparse frame at 12 has no checkpoint"],
    [[encodeRecord(Buffer.from([1]))], deltaHeader("RQSD", 5), "Sparse frame at 17 has no checkpoint"],
    [[lmu, encodeSegmentBoundaryFrame()], deltaHeader("LMSD", lmu.length + 16), "has no checkpoint"],
    [[lmu, encodeSegmentContextEndFrame()], deltaHeader("LMSD", lmu.length + 16), "has no checkpoint"],
    [[lmu, encodeParserBootstrapFrame("lmu", Buffer.alloc(1))], deltaHeader("LMSD", lmu.length + 21), "has no checkpoint"],
    [[generic, encodeSegmentContextFrame()], deltaHeader("LMSD", generic.length + 16), "Invalid LMU sparse checkpoint identity at 356"],
    [[lmu], deltaHeader("LMSD", lmu.length + 1), `Invalid sparse checkpoint distance at ${12 + lmu.length}`],
    [[lmu], deltaHeader("LMSD", 0), `Invalid sparse checkpoint distance at ${12 + lmu.length}`],
    [[generic], Buffer.from("RQSD"), "Invalid sparse checkpoint distance at 340"],
    [[generic], deltaHeader("LMSD", generic.length), "Invalid LMU sparse checkpoint identity at 340"],
    [[generic], deltaHeader("KNSD", generic.length), "Invalid Kunos sparse checkpoint identity at 340"],
    [[kunos], deltaHeader("RQSD", kunos.length), `Invalid generic sparse checkpoint identity at ${12 + kunos.length}`],
  ];
  for (const [before, delta, message] of cases) {
    const bytes = Buffer.concat([encodeMetaFrame(), ...before, encodeRecord(delta)]);
    expect(() => [...iterateSessionCaptureRecords(bytes)]).toThrow(message);
    await expect(streamRecords(bytes, true)).rejects.toThrow(message);
  }
});

test("metadata before a frame sets its prefix offset until a segment marker clears it", async () => {
  const batch = Buffer.alloc(20);
  batch.writeUInt32LE(ACC_BROADCAST_CAPTURE_MAGIC, 0);
  batch.writeUInt32LE(1, 4);
  batch.writeDoubleLE(5, 8);
  const accRecord = meta(batch);
  const malformed = meta(batch.subarray(0, 12));
  const note = meta(Buffer.from("other metadata"));
  const frame = encodeRecord(Buffer.from([7]), 30);
  const bytes = Buffer.concat([
    encodeMetaFrame(), accRecord, malformed, frame, note, frame, note, encodeSegmentContextFrame(), frame,
  ]);

  const records = [...iterateSessionCaptureRecords(bytes)];
  expect(await streamRecords(bytes, false)).toEqual(records);
  expect(records.map(({ kind }) => kind)).toEqual([
    "acc-broadcast", "acc-broadcast-malformed", "frame", "metadata", "frame", "metadata", "segment-context", "frame",
  ]);
  expect(records[0]).toEqual({ kind: "acc-broadcast", offset: 12, endOffset: 40, bytes: accRecord, batch: { frameReceivedAtMs: 5, events: [], detectsRestarts: false } });
  expect(records[1]).toMatchObject({ offset: 40, endOffset: 60, bytes: malformed, reason: "invalid ACCB magic" });
  expect(records[3]).toMatchObject({ offset: 73, endOffset: 95, bytes: note });
  expect(records.filter((record) => record.kind === "frame").map(({ prefixOffset }) => prefixOffset)).toEqual([12, 73, undefined]);
});

test("only strict reads reject unknown markers and metadata", async () => {
  const frame = encodeRecord(Buffer.from([7]));
  const unknownMarker = Buffer.concat([encodeMetaFrame(), meta(uint32s(1, 1)), frame]);
  const unknownMetadata = Buffer.concat([encodeMetaFrame(), meta(Buffer.from("other metadata")), frame]);
  await expect(streamRecords(unknownMarker, true)).rejects.toThrow("Unknown capture segment marker at 12");
  await expect(streamRecords(unknownMetadata, true)).rejects.toThrow("Unknown capture metadata at 12");
  expect((await streamRecords(unknownMarker, false)).map(({ kind }) => kind)).toEqual(["frame"]);
  expect([...iterateSessionCaptureRecords(unknownMarker)].map(({ kind }) => kind)).toEqual(["frame"]);
  expect(() => [...iterateSessionCaptureRecords(unknownMarker, undefined, { strict: true })]).toThrow("Unknown capture segment marker at 12");

  const repeatedHeader = Buffer.concat([encodeMetaFrame(), encodeMetaFrame(9), frame]);
  expect([...iterateSessionCaptureRecords(repeatedHeader)].map(({ kind }) => kind)).toEqual(["frame"]);
  expect((await streamRecords(repeatedHeader, false)).map(({ kind }) => kind)).toEqual(["metadata", "frame"]);
});

test("reading from a sparse frame returns only records from that offset on", () => {
  const encoder = new SparseCaptureEncoder("lmu");
  const parts = [encodeMetaFrame()];
  const offsets: number[] = [];
  let offset = parts[0]!.length;
  for (let index = 0; index < 4; index++) {
    offsets.push(offset);
    const record = encodeRecord(encoder.encode(lmuFrame(index), offset), index * 10);
    parts.push(record);
    offset += record.length;
  }
  const bytes = Buffer.concat(parts);
  const all = [...iterateSessionCaptureRecords(bytes)];
  expect(all.map((record) => record.kind === "frame" && record.frame.at(-1))).toEqual([0, 1, 2, 3]);
  expect([...iterateSessionCaptureRecords(bytes, offsets[2])]).toEqual(all.slice(2));

  const distanceAt = offsets[2]! + 12 + 4;
  for (const distance of [0, offsets[2]!, offsets[2]! - offsets[1]!]) {
    const corrupt = Buffer.from(bytes);
    corrupt.writeUInt32LE(distance, distanceAt);
    expect(() => [...iterateSessionCaptureRecords(corrupt, offsets[2])]).toThrow(/^Invalid sparse checkpoint distance$/);
  }
});

test("buffer decoding keeps complete records and strict mode names the truncated offset", () => {
  const complete = Buffer.concat([encodeMetaFrame(), encodeRecord(Buffer.from([1, 2, 3]), 10)]);
  for (const next of [encodeRecord(Buffer.from([4, 5, 6])), encodeRecord(Buffer.from([4, 5, 6]), 20), encodeSegmentBoundaryFrame()]) {
    for (let end = 1; end < next.length; end++) {
      const bytes = Buffer.concat([complete, next.subarray(0, end)]);
      expect([...iterateSessionCaptureRecords(bytes)]).toEqual([
        { kind: "frame", offset: 12, endOffset: 27, frame: Buffer.from([1, 2, 3]), frameTimeMs: 10 },
      ]);
      expect(() => [...iterateSessionCaptureRecords(bytes, undefined, { strict: true })]).toThrow("Truncated session capture record at 27");
    }
  }
});
