import { describe, expect, test } from "bun:test";
import { IRacingSourceFrameEncoder } from "@raceiq/capture-formats/iracing/source-frame";
import { ACC_PACKED_MAGIC, packTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import { inspectDownsampleRecording, DownsampleRecordingError } from "../../src";
import { encodeFrameLength, encodeParserBootstrapFrame, iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { fmFrame, records, parser } from "../support/capture-records";

test("does not seed an indexed F1 lap with telemetry from preceding session UID", async () => {
  const frame = (uid: bigint, packetId: number, time: number) => {
    const value = Buffer.alloc(29);
    value.writeUInt16LE(2025, 0);
    value[6] = packetId;
    value.writeBigUInt64LE(uid, 7);
    value.writeFloatLE(time, 15);
    return value;
  };
  const frames = [frame(1n, 6, 0), frame(2n, 6, 0.01), frame(2n, 2, 0.02)];
  const lapOffset = frames[0]!.length + encodeFrameLength(frames[0]!.length).length;
  const source = {
    gameId: "f1-2025" as const,
    records: records(frames),
    createTelemetryParser: parser,
    lapIndexes: [{ lapId: 1, rawByteOffset: lapOffset, rawFrameCount: 2 }],
  };
  const inspection = await inspectDownsampleRecording(source);
  expect(inspection.laps[0]?.f1EndpointTelemetry.map(({ first, last }) => [first.ordinal, last.ordinal])).toEqual([[1, 1]]);
});

test("rejects checkpoint-initialized recordings without interpreting frames with missing parser state", async () => {
  const bootstrap = encodeParserBootstrapFrame("f1-2025", Buffer.from("checkpoint"));
  const source = {
    gameId: "f1-2025" as const,
    records: async function* () {
      yield* iterateSessionCaptureRecords(bootstrap);
    },
    createTelemetryParser: parser,
    lapIndexes: [],
  };
  await expect(inspectDownsampleRecording(source)).rejects.toMatchObject({
    reason: "unsupported-format",
  });
});
describe("inspectDownsampleRecording", () => {
  test("maps overlapping half-open lap windows by all-frame ordinal", async () => {
    const frames = [0, 1, 2, 3].map(fmFrame);
    const result = await inspectDownsampleRecording({
      gameId: "fm-2023",
      records: records(frames),
      createTelemetryParser: parser,
      lapIndexes: [
        { lapId: 1, rawByteOffset: 0, rawFrameCount: 3 },
        { lapId: 2, rawByteOffset: 0, rawFrameCount: 2 },
        { lapId: 3, rawByteOffset: encodeFrameLength(324).length + 324, rawFrameCount: 3 },
        { lapId: 4, rawByteOffset: null, rawFrameCount: 0 },
      ],
    });
    expect(result.laps.map((lap) => [lap.lapId, lap.startOrdinal, lap.endOrdinal, lap.expectedRawByteOffset, lap.expectedRawFrameCount])).toEqual([
      [1, 0, 3, 0, 3],
      [2, 0, 2, 0, 2],
      [3, 1, 4, 328, 3],
    ]);
  });
  test("measures observed telemetry frequency from recorded sample timestamps", async () => {
    const result = await inspectDownsampleRecording({
      gameId: "fm-2023",
      records: records([fmFrame(0), fmFrame(20), fmFrame(40)], [0, 20, 40]),
      createTelemetryParser: parser,
      lapIndexes: [],
    });
    expect(result.streams[0]?.sampleRateHz).toBe(50);
  });
  test("measures the first 1000 stream samples and ignores later pauses", async () => {
    const frames = Array.from({ length: 1001 }, (_, index) => fmFrame(index));
    const times = Array.from({ length: 1001 }, (_, index) => index < 1000 ? index * 20 : 100_000);
    const result = await inspectDownsampleRecording({
      gameId: "fm-2023",
      records: records(frames, times),
      createTelemetryParser: parser,
      lapIndexes: [],
    });
    expect(result.streams[0]?.sampleRateHz).toBe(50);
  });
  test("unwraps FM rollover and uses recorder time only for complete streams", async () => {
    const rollover = await inspectDownsampleRecording({
      gameId: "fm-2023",
      records: records([fmFrame(0xfffffff0), fmFrame(20)]),
      createTelemetryParser: parser,
      lapIndexes: [],
    });
    expect(rollover.streams[0]?.clock).toBe("fm-timestamp");
    expect(rollover.streams[0]!.lastTelemetry.timeMs).toBeGreaterThan(0xffffffff);

    const recorderClock = await inspectDownsampleRecording({
      gameId: "fm-2023",
      records: records([fmFrame(10), fmFrame(20)], [500, 600]),
      createTelemetryParser: parser,
      lapIndexes: [],
    });
    expect(recorderClock.streams[0]).toMatchObject({
      clock: "recorder",
      firstTelemetry: { timeMs: 500 },
      lastTelemetry: { timeMs: 600 },
    });
  });

  test("rejects indexed windows past end and native telemetry without timestamps", async () => {
    const frames = [fmFrame(1), fmFrame(2)];
    await expect(
      inspectDownsampleRecording({
        gameId: "fm-2023",
        records: records(frames),
        createTelemetryParser: parser,
        lapIndexes: [{ lapId: 1, rawByteOffset: 0, rawFrameCount: 3 }],
      }),
    ).rejects.toBeInstanceOf(DownsampleRecordingError);
    const accFrame = packTriplet(ACC_PACKED_MAGIC, 1, 1, Buffer.alloc(1), Buffer.alloc(1), Buffer.alloc(1));
    await expect(
      inspectDownsampleRecording({
        gameId: "acc",
        records: records([accFrame]),
        createTelemetryParser: parser,
        lapIndexes: [],
      }),
    ).rejects.toMatchObject({ reason: "unreliable-time" });
    await expect(
      inspectDownsampleRecording({
        gameId: "acc",
        records: records([fmFrame(1)]),
        createTelemetryParser: parser,
        lapIndexes: [],
      }),
    ).rejects.toMatchObject({ reason: "unsupported-format" });
  });

  test("validates nested iRacing source frames during streaming", async () => {
    const encoder = new IRacingSourceFrameEncoder();
    const base = {
      schemaVersion: 2 as const,
      session: {
        sessionId: 1,
        subSessionId: 1,
        sessionNum: 1,
        driverCarIdx: 0,
        trackId: 1,
        trackName: "test",
        trackLengthM: 1,
        carId: 1,
        carName: "test",
        carClassId: 1,
        carClassName: "test",
        engineIdleRpm: 1,
        engineRedlineRpm: 2,
        engineCylinderCount: 4,
      },
      values: { SessionTick: 1 },
    };
    const session = encoder.encode(base);
    const next = encoder.encode({ ...base, values: { SessionTick: 2 } });
    const valid = await inspectDownsampleRecording({
      gameId: "iracing",
      records: records([session, next], [0, 1]),
      createTelemetryParser: parser,
      lapIndexes: [],
    });
    expect(valid.frameCount).toBe(2);
    await expect(
      inspectDownsampleRecording({
        gameId: "iracing",
        records: records([Buffer.from("bad")]),
        createTelemetryParser: parser,
        lapIndexes: [],
      }),
    ).rejects.toMatchObject({ reason: "unsupported-format" });
  });
  test("excludes context packets from lap telemetry endpoints", async () => {
    const pre = fmFrame(0);
    const context = fmFrame(10);
    const post = fmFrame(20);
    const stream = async function* () {
      yield { kind: "frame" as const, offset: 0, endOffset: 328, frame: pre };
      yield { kind: "segment-context" as const, offset: 328, endOffset: 344 };
      yield { kind: "frame" as const, offset: 344, endOffset: 672, frame: context };
      yield { kind: "segment-context-end" as const, offset: 672, endOffset: 688 };
      yield { kind: "frame" as const, offset: 688, endOffset: 1016, frame: post };
    };
    await expect(
      inspectDownsampleRecording({
        gameId: "fm-2023",
        records: stream,
        createTelemetryParser: parser,
        lapIndexes: [{ lapId: 1, rawByteOffset: 344, rawFrameCount: 1 }],
      }),
    ).rejects.toMatchObject({ reason: "unsupported-format" });
    const valid = await inspectDownsampleRecording({
      gameId: "fm-2023",
      records: stream,
      createTelemetryParser: parser,
      lapIndexes: [{ lapId: 2, rawByteOffset: 344, rawFrameCount: 2 }],
    });
    expect(valid.laps[0]?.firstTelemetry.ordinal).toBe(2);
    expect(valid.laps[0]?.lastTelemetry.ordinal).toBe(2);
  });

  test("parses iRacing context without resetting nested source deltas", async () => {
    const encoder = new IRacingSourceFrameEncoder();
    const base = {
      schemaVersion: 2 as const,
      session: {
        sessionId: 1,
        subSessionId: 1,
        sessionNum: 1,
        driverCarIdx: 0,
        trackId: 1,
        trackName: "test",
        trackLengthM: 1,
        carId: 1,
        carName: "test",
        carClassId: 1,
        carClassName: "test",
        engineIdleRpm: 1,
        engineRedlineRpm: 2,
        engineCylinderCount: 4,
      },
      values: { SessionTick: 1 },
    };
    const frames = [encoder.encode(base), encoder.encode({ ...base, values: { SessionTick: 2 } }), encoder.encode({ ...base, values: { SessionTick: 3 } })];
    let parses = 0;
    const stream = async function* () {
      yield { kind: "frame" as const, offset: 0, endOffset: 200, frame: frames[0]!, frameTimeMs: 0 };
      yield { kind: "segment-context" as const, offset: 200, endOffset: 216 };
      yield { kind: "frame" as const, offset: 216, endOffset: 400, frame: frames[1]!, frameTimeMs: 1 };
      yield { kind: "segment-context-end" as const, offset: 400, endOffset: 416 };
      yield { kind: "frame" as const, offset: 416, endOffset: 600, frame: frames[2]!, frameTimeMs: 2 };
    };
    const result = await inspectDownsampleRecording({
      gameId: "iracing",
      records: stream,
      createTelemetryParser: () => ({
        parse: () => {
          parses++;
          return true;
        },
        reset: () => {},
      }),
      lapIndexes: [],
    });
    expect(parses).toBe(3);
    expect(result.contextRanges).toEqual([{ startOrdinal: 1, endOrdinal: 2 }]);
    expect(result.frameCount).toBe(3);
  });

  test("uses complete recorder timestamps when F1 simulator time is nonfinite", async () => {
    const packet = (tick: number) => {
      const frame = Buffer.alloc(29);
      frame.writeUInt16LE(2025, 0);
      frame[6] = 0;
      frame.writeFloatLE(Number.NaN, 15);
      frame.writeUInt32LE(tick, 19);
      return frame;
    };
    const result = await inspectDownsampleRecording({
      gameId: "f1-2025",
      records: records([packet(1), packet(2)], [100, 200]),
      createTelemetryParser: parser,
      lapIndexes: [],
    });
    expect(result.streams[0]).toMatchObject({ clock: "recorder", firstTelemetry: { timeMs: 100 } });
    await expect(
      inspectDownsampleRecording({
        gameId: "f1-2025",
        records: records([packet(1)]),
        createTelemetryParser: parser,
        lapIndexes: [],
      }),
    ).rejects.toMatchObject({ reason: "unreliable-time" });
  });

  test("resets segment parsing state", async () => {
    const data = [fmFrame(1)];
    const stream = async function* () {
      yield { kind: "frame" as const, offset: 0, endOffset: 340, frame: data[0]! };
      yield { kind: "segment-boundary" as const, offset: 340, endOffset: 356 };
      yield { kind: "frame" as const, offset: 356, endOffset: 696, frame: fmFrame(2) };
    };
    const result = await inspectDownsampleRecording({ gameId: "fm-2023", records: stream, createTelemetryParser: parser, lapIndexes: [] });
    expect(result.segmentCount).toBe(2);
  });
});

test("names the reason a recording cannot be inspected", async () => {
  const f1 = (format: number, length = 29) => {
    const frame = Buffer.alloc(length);
    frame.writeUInt16LE(format, 0);
    return frame;
  };
  const cases = [
    ["f1-2025", [f1(2025, 28)], "Truncated F1 packet"],
    ["f1-2025", [f1(1999)], "Invalid F1 packet header"],
    ["fm-2023", [Buffer.alloc(8)], "Invalid FM packet framing"],
    ["acc", [Buffer.alloc(8)], "Invalid Kunos packed frame"],
    ["ac-evo", [packTriplet(ACC_PACKED_MAGIC, 1, 1, Buffer.alloc(1), Buffer.alloc(1), Buffer.alloc(1))], "Invalid Kunos packed frame"],
    ["lmu", [Buffer.alloc(8)], "Invalid LMU source frame"],
    ["iracing", [Buffer.alloc(8)], "Invalid iRacing source delta chain"],
    ["fm-2023", [], "Empty recording"],
  ] as const;
  for (const [gameId, frames, message] of cases) {
    await expect(
      inspectDownsampleRecording({ gameId, records: records([...frames]), createTelemetryParser: parser, lapIndexes: [] }),
    ).rejects.toMatchObject({ reason: "unsupported-format", message });
  }
  await expect(
    inspectDownsampleRecording({
      gameId: "fm-2023",
      records: records([fmFrame(1)]),
      createTelemetryParser: () => ({ parse: () => false, reset: () => {} }),
      lapIndexes: [],
    }),
  ).rejects.toThrow("Recording has no replayable telemetry");
});

test("rejects lap indexes with invalid or repeated values", async () => {
  const valid = { lapId: 7, rawByteOffset: 0, rawFrameCount: 1 };
  for (const lapIndexes of [
    [{ ...valid, lapId: 0 }],
    [{ ...valid, rawByteOffset: -1 }],
    [{ ...valid, rawByteOffset: 0.5 }],
    [{ ...valid, rawFrameCount: 0 }],
    [{ ...valid, rawFrameCount: null }],
    [valid, { ...valid, rawByteOffset: null }],
  ]) {
    await expect(
      inspectDownsampleRecording({ gameId: "fm-2023", records: records([fmFrame(1)]), createTelemetryParser: parser, lapIndexes }),
    ).rejects.toThrow(`Invalid lap index ${lapIndexes[0]!.lapId}`);
  }
});
