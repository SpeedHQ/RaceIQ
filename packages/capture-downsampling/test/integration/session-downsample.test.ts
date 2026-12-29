import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { createIRacingSourceDecoderState, decodeIRacingSourceFrame, IRacingSourceFrameEncoder } from "@raceiq/capture-formats/iracing/source-frame";
import { inspectDownsampleRecording, rewriteDownsampleRecording, validateDownsampleRecording } from "../../src";
import { decompressIfGzipSync, encodeFrameLength, iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { decodeStoredBytes, readStoredEncoding } from "@raceiq/capture-formats/session/stored-file";
import { fmFrame, records, parser } from "../support/capture-records";

test("retains each F1 telemetry family state at an interior lap endpoint", async () => {
  const root = mkdtempSync(join(tmpdir(), "capture-downsample-f1-lap-endpoint-"));
  try {
    const frames: Buffer[] = [];
    for (let tick = 0; tick < 12; tick++) {
      for (const packetId of [0, 6, 13]) {
        const frame = Buffer.alloc(29);
        frame.writeUInt16LE(2025, 0);
        frame[6] = packetId;
        frame.writeBigUInt64LE(1n, 7);
        frame.writeFloatLE(tick * 0.011, 15);
        frame.writeUInt32LE(tick * 3 + packetId, 19);
        frames.push(frame);
      }
    }
    const lapIndexes = [{ lapId: 1, rawByteOffset: 0, rawFrameCount: 32 }];
    const source = { gameId: "f1-2025" as const, records: records(frames), createTelemetryParser: parser, lapIndexes };
    const inspection = await inspectDownsampleRecording(source);
    expect(inspection.laps[0]?.f1EndpointTelemetry.map(({ first, last }) => [first.ordinal, last.ordinal])).toEqual([
      [0, 30],
      [1, 31],
      [2, 29],
    ]);
    const outputPath = join(root, "f1-lap-endpoint.bin");
    await rewriteDownsampleRecording(source, inspection, { targetHz: 50, outputPath, encoding: "identity" });
    const outputFrames = [...iterateSessionCaptureRecords(decompressIfGzipSync(readFileSync(outputPath)))]
      .filter((record) => record.kind === "frame")
      .map((record) => record.frame);
    for (const packetId of [0, 6, 13]) {
      const expectedValue = packetId === 13 ? 40 : 30 + packetId;
      const endpointPacket = outputFrames.find((frame) => frame[6] === packetId && frame.readUInt32LE(19) === expectedValue);
      expect(endpointPacket).toBeDefined();
      expect(endpointPacket?.readUInt32LE(19)).toBe(expectedValue);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("downsamples F1 2026 recordings with the shared packet-format check", async () => {
  const root = mkdtempSync(join(tmpdir(), "capture-downsample-f1-2026-"));
  try {
    const frames = Array.from({ length: 30 }, (_, tick) => {
      const frame = Buffer.alloc(29);
      frame.writeUInt16LE(2026, 0);
      frame[6] = 0;
      frame.writeBigUInt64LE(1n, 7);
      frame.writeFloatLE(tick / 50, 15);
      frame.writeUInt32LE(tick, 19);
      return frame;
    });
    const source = { gameId: "f1-2025" as const, records: records(frames), createTelemetryParser: parser, lapIndexes: [] };
    const inspection = await inspectDownsampleRecording(source);
    expect(inspection.streams).toHaveLength(1);
    expect(inspection.streams[0]).toMatchObject({ stream: "f1:1:0", clock: "f1-session-time" });

    const outputPath = join(root, "f1-2026-downsampled.bin");
    const result = await rewriteDownsampleRecording(source, inspection, { targetHz: 50, outputPath, encoding: "identity" });
    expect(result.frameCount).toBeGreaterThan(0);
    const outputRecords = [...iterateSessionCaptureRecords(readFileSync(outputPath))];
    const outputSource = { ...source, records: async function* () { yield* outputRecords; } };
    await validateDownsampleRecording(outputSource, result);
    const outputFormats = outputRecords
      .filter((record) => record.kind === "frame")
      .map((record) => record.frame.readUInt16LE(0));
    expect(outputFormats.length).toBeGreaterThan(0);
    expect(outputFormats.every((format) => format === 2026)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("retains latest F1 family update immediately before indexed lap start", async () => {
  const root = mkdtempSync(join(tmpdir(), "capture-downsample-f1-prelap-"));
  try {
    const frame = (packetId: number, time: number, marker: number) => {
      const value = Buffer.alloc(29);
      value.writeUInt16LE(2025, 0);
      value[6] = packetId;
      value.writeBigUInt64LE(1n, 7);
      value.writeFloatLE(time, 15);
      value.writeUInt32LE(marker, 19);
      return value;
    };
    const frames = [
      frame(6, 0, 100),
      frame(6, 0.01, 200),
      frame(2, 0.011, 201),
      frame(6, 0.02, 300),
      frame(2, 0.021, 301),
      frame(6, 0.03, 400),
      frame(2, 0.031, 401),
    ];
    const lapOffset = frames.slice(0, 2).reduce((offset, value) => offset + encodeFrameLength(value.length).length + value.length, 0);
    const source = {
      gameId: "f1-2025" as const,
      records: records(frames),
      createTelemetryParser: parser,
      lapIndexes: [{ lapId: 1, rawByteOffset: lapOffset, rawFrameCount: 5 }],
    };
    const inspection = await inspectDownsampleRecording(source);
    expect(inspection.laps[0]?.f1EndpointTelemetry.map(({ first, last }) => [first.ordinal, last.ordinal])).toEqual([[1, 5]]);
    const outputPath = join(root, "f1-prelap.bin");
    await rewriteDownsampleRecording(source, inspection, { targetHz: 50, outputPath, encoding: "identity" });
    const outputFrames = [...iterateSessionCaptureRecords(decompressIfGzipSync(readFileSync(outputPath)))]
      .filter((record) => record.kind === "frame")
      .map((record) => record.frame);
    expect(outputFrames.some((value) => value[6] === 6 && value.readUInt32LE(19) === 200)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("retains delayed finish at interior indexed lap endpoint without successor index", async () => {
  const root = mkdtempSync(join(tmpdir(), "capture-downsample-delayed-interior-"));
  try {
    const frames = Array.from({ length: 30 }, (_, index) => fmFrame(index * 10));
    const source = {
      gameId: "fm-2023" as const,
      records: records(frames),
      createTelemetryParser: parser,
      lapIndexes: [{ lapId: 1, rawByteOffset: 0, rawFrameCount: 9 }],
      appendsDelayedFinishFrame: true,
    };
    const inspection = await inspectDownsampleRecording(source);
    const outputPath = join(root, "finish-interior.bin");
    await rewriteDownsampleRecording(source, inspection, { targetHz: 50, outputPath, encoding: "identity" });
    const output = [...iterateSessionCaptureRecords(readFileSync(outputPath))]
      .filter((record) => record.kind === "frame")
      .map((record) => record.frame.readUInt32LE(4));
    expect(output).toEqual([0, 20, 40, 60, 80, 90, 100, 120, 140, 160, 180, 200, 220, 240, 260, 280, 290]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("segment boundary ends context and restores 50 Hz throttling", async () => {
  const root = mkdtempSync(join(tmpdir(), "capture-downsample-context-reset-"));
  try {
    const source = {
      gameId: "fm-2023" as const,
      records: async function* () {
        yield { kind: "segment-context" as const, offset: 0, endOffset: 16 };
        yield { kind: "frame" as const, offset: 16, endOffset: 356, frame: fmFrame(0) };
        yield { kind: "segment-boundary" as const, offset: 356, endOffset: 372 };
        let offset = 372;
        for (let index = 0; index < 100; index++) {
          const frame = fmFrame(index * 10);
          const endOffset = offset + encodeFrameLength(frame.length).length + frame.length;
          yield { kind: "frame" as const, offset, endOffset, frame };
          offset = endOffset;
        }
      },
      createTelemetryParser: parser,
      lapIndexes: [],
    };
    const inspection = await inspectDownsampleRecording(source);
    const outputPath = join(root, "context-reset.bin");
    const result = await rewriteDownsampleRecording(source, inspection, { targetHz: 50, outputPath, encoding: "identity" });
    const output = [...iterateSessionCaptureRecords(readFileSync(outputPath))]
      .filter((record) => record.kind === "frame")
      .map((record) => record.frame.readUInt32LE(4));
    expect(output).toEqual([0, 0, ...Array.from({ length: 49 }, (_, index) => (index + 1) * 20), 990]);
    expect(result.frameCount).toBe(output.length);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rewrites 100 Hz FM streams to each configured ceiling and validates plain, gzip and zstd output", async () => {
  const root = mkdtempSync(join(tmpdir(), "capture-downsample-"));
  try {
    const frames = Array.from({ length: 1000 }, (_, index) => fmFrame(index * 10));
    const source = { gameId: "fm-2023" as const, records: records(frames), createTelemetryParser: parser, lapIndexes: [] };
    const inspection = await inspectDownsampleRecording(source);
    for (const [targetHz, minimum] of [
      [50, 500],
      [60, 600],
      [70, 700],
      [80, 800],
      [90, 900],
      [100, 1000],
    ] as const) {
      const encoding = targetHz === 50 ? "gzip" : targetHz === 60 ? "zstd" : "identity";
      const outputPath = join(root, `rate-${targetHz}.bin${encoding === "gzip" ? ".gz" : ""}`);
      const result = await rewriteDownsampleRecording(source, inspection, { targetHz, outputPath, encoding });
      expect(await readStoredEncoding(outputPath)).toBe(encoding);
      expect(result.sourceFrameCount).toBe(1000);
      expect(result.frameCount).toBeGreaterThanOrEqual(minimum);
      expect(result.frameCount).toBeLessThanOrEqual(minimum + 2);
      const bytes = readFileSync(outputPath),
        expanded = decodeStoredBytes(bytes);
      expect(expanded.readUInt32LE(8)).toBe(result.frameCount);
      const emitted = [...iterateSessionCaptureRecords(expanded)].filter((record) => record.kind === "frame");
      const first = emitted[0];
      const last = emitted.at(-1);
      expect(first?.kind === "frame" ? first.frame.readUInt32LE(4) : undefined).toBe(0);
      expect(last?.kind === "frame" ? last.frame.readUInt32LE(4) : undefined).toBe(9990);
      const output = {
        ...source,
        records: async function* () {
          yield* iterateSessionCaptureRecords(expanded);
        },
      };
      await validateDownsampleRecording(output, result);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("throttles F1 telemetry families independently while preserving ancillary packets and UID streams", async () => {
  const root = mkdtempSync(join(tmpdir(), "capture-downsample-f1-"));
  try {
    const frames: Buffer[] = [];
    for (let tick = 0; tick < 1000; tick++)
      for (const packetId of [0, 6, 13, 1]) {
        const frame = Buffer.alloc(29);
        frame.writeUInt16LE(2025, 0);
        frame[6] = packetId;
        frame.writeBigUInt64LE(tick < 500 ? 1n : 2n, 7);
        frame.writeFloatLE((tick < 500 ? tick : tick - 500) / 100, 15);
        frame.writeUInt32LE(tick, 19);
        frames.push(frame);
      }
    const source = { gameId: "f1-2025" as const, records: records(frames), createTelemetryParser: parser, lapIndexes: [] };
    const inspection = await inspectDownsampleRecording(source),
      outputPath = join(root, "f1.bin");
    const result = await rewriteDownsampleRecording(source, inspection, { targetHz: 50, outputPath, encoding: "identity" });
    const expanded = decompressIfGzipSync(readFileSync(outputPath));
    const output = {
      ...source,
      records: async function* () {
        yield* iterateSessionCaptureRecords(expanded);
      },
    };
    await validateDownsampleRecording(output, result);
    const counts = new Map<number, number>();
    const perSession = new Map<string, number>();
    for (const record of iterateSessionCaptureRecords(expanded)) {
      if (record.kind !== "frame") continue;
      const packetId = record.frame[6]!;
      const uid = record.frame.readBigUInt64LE(7).toString();
      counts.set(packetId, (counts.get(packetId) ?? 0) + 1);
      const key = `${uid}:${packetId}`;
      perSession.set(key, (perSession.get(key) ?? 0) + 1);
    }
    for (const packetId of [0, 6, 13]) {
      expect(counts.get(packetId)).toBeGreaterThanOrEqual(500);
      expect(counts.get(packetId)).toBeLessThan(1000);
      expect(perSession.get(`1:${packetId}`)).toBeGreaterThanOrEqual(250);
      expect(perSession.get(`2:${packetId}`)).toBeGreaterThanOrEqual(250);
    }
    expect(counts.get(1)).toBe(1000);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("refuses an occupied rewrite target without changing it", async () => {
  const root = mkdtempSync(join(tmpdir(), "capture-downsample-conflict-"));
  try {
    const outputPath = join(root, "occupied.bin"),
      existing = Buffer.from("preserve");
    writeFileSync(outputPath, existing);
    const frames = [fmFrame(0), fmFrame(10)];
    const source = { gameId: "fm-2023" as const, records: records(frames), createTelemetryParser: parser, lapIndexes: [] };
    const inspection = await inspectDownsampleRecording(source);
    await expect(rewriteDownsampleRecording(source, inspection, { targetHz: 50, outputPath, encoding: "identity" })).rejects.toThrow("already exists");
    expect(readFileSync(outputPath)).toEqual(existing);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("refuses occupied compressed target and temp paths without deleting conflicts", async () => {
  const root = mkdtempSync(join(tmpdir(), "capture-downsample-gzip-conflict-"));
  try {
    const source = { gameId: "fm-2023" as const, records: records([fmFrame(0), fmFrame(10)]), createTelemetryParser: parser, lapIndexes: [] };
    const inspection = await inspectDownsampleRecording(source);
    for (const encoding of ["gzip", "zstd"] as const) {
      for (const suffix of ["", ".tmp", ".raw.tmp"]) {
        const outputPath = join(root, `occupied-${encoding}-${suffix || "target"}.bin`);
        const conflictPath = `${outputPath}${suffix}`;
        const existing = Buffer.from(`preserve-${suffix}`);
        writeFileSync(conflictPath, existing);
        await expect(rewriteDownsampleRecording(source, inspection, { targetHz: 50, outputPath, encoding })).rejects.toThrow("already exists");
        expect(readFileSync(conflictPath)).toEqual(existing);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("removes its partial output when source iteration fails", async () => {
  const root = mkdtempSync(join(tmpdir(), "capture-downsample-failure-"));
  try {
    const frames = [fmFrame(0), fmFrame(10)];
    let pass = 0;
    const source = {
      gameId: "fm-2023" as const,
      records: async function* () {
        pass++;
        yield { kind: "frame" as const, offset: 0, endOffset: 328, frame: frames[0]! };
        if (pass === 2) throw new Error("injected source read failure");
        yield { kind: "frame" as const, offset: 328, endOffset: 656, frame: frames[1]! };
      },
      createTelemetryParser: parser,
      lapIndexes: [],
    };
    const inspection = await inspectDownsampleRecording(source);
    const outputPath = join(root, "failure.bin");
    await expect(rewriteDownsampleRecording(source, inspection, { targetHz: 50, outputPath, encoding: "identity" })).rejects.toThrow("injected source read failure");
    expect(existsSync(outputPath)).toBe(false);
    expect(existsSync(`${outputPath}.tmp`)).toBe(false);
    expect(existsSync(`${outputPath}.raw.tmp`)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("keeps iRacing change carried only by dropped source delta", async () => {
  const root = mkdtempSync(join(tmpdir(), "capture-downsample-iracing-"));
  try {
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
    };
    const frames = [
      encoder.encode({ ...base, values: { SessionTick: 0, Changed: 0 } }),
      encoder.encode({ ...base, values: { SessionTick: 1, Changed: 77 } }),
      encoder.encode({ ...base, values: { SessionTick: 2, Changed: 77 } }),
      encoder.encode({ ...base, values: { SessionTick: 3, Changed: 77 } }),
    ];
    const source = { gameId: "iracing" as const, records: records(frames, [0, 10, 20, 30]), createTelemetryParser: parser, lapIndexes: [] };
    const inspection = await inspectDownsampleRecording(source),
      outputPath = join(root, "iracing.bin");
    const result = await rewriteDownsampleRecording(source, inspection, { targetHz: 50, outputPath, encoding: "identity" });
    const bytes = readFileSync(outputPath),
      output = {
        ...source,
        records: async function* () {
          yield* iterateSessionCaptureRecords(decompressIfGzipSync(bytes));
        },
      };
    await validateDownsampleRecording(output, result);
    const decoder = createIRacingSourceDecoderState(),
      retained: number[] = [];
    for await (const record of output.records())
      if (record.kind === "frame") {
        const frame = decodeIRacingSourceFrame(record.frame, decoder);
        expect(frame).not.toBeNull();
        retained.push(frame!.values.Changed as number);
      }
    expect(retained).toContain(77);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("rewrites overlapping lap windows with selected all-frame counts", async () => {
  const root = mkdtempSync(join(tmpdir(), "capture-downsample-laps-"));
  try {
    const frames = Array.from({ length: 10 }, (_, index) => fmFrame(index * 10));
    const lapIndexes = [
      { lapId: 1, rawByteOffset: 0, rawFrameCount: 10 },
      { lapId: 2, rawByteOffset: 0, rawFrameCount: 5 },
      { lapId: 3, rawByteOffset: 2 * (encodeFrameLength(324).length + 324), rawFrameCount: 6 },
    ];
    const source = { gameId: "fm-2023" as const, records: records(frames), createTelemetryParser: parser, lapIndexes };
    const inspection = await inspectDownsampleRecording(source),
      outputPath = join(root, "laps.bin");
    const result = await rewriteDownsampleRecording(source, inspection, { targetHz: 50, outputPath, encoding: "identity" });
    expect(result.lapIndexes.map(({ lapId, rawFrameCount }) => [lapId, rawFrameCount])).toEqual([
      [1, 7],
      [2, 3],
      [3, 4],
    ]);
    const bytes = readFileSync(outputPath),
      output = {
        ...source,
        lapIndexes: result.lapIndexes.map(({ lapId, rawByteOffset, rawFrameCount }) => ({ lapId, rawByteOffset, rawFrameCount })),
        records: async function* () {
          yield* iterateSessionCaptureRecords(decompressIfGzipSync(bytes));
        },
      };
    await validateDownsampleRecording(output, result);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("keeps the FM sampling rhythm when the game clock rolls over", async () => {
  const root = mkdtempSync(join(tmpdir(), "capture-downsample-rollover-"));
  try {
    const ticks = Array.from({ length: 8 }, (_, index) => (0x100000000 - 25 + index * 10) % 0x100000000);
    const source = { gameId: "fm-2023" as const, records: records(ticks.map(fmFrame)), createTelemetryParser: parser, lapIndexes: [] };
    const inspection = await inspectDownsampleRecording(source);
    const outputPath = join(root, "rollover.bin");
    await rewriteDownsampleRecording(source, inspection, { targetHz: 50, outputPath, encoding: "identity" });
    const kept = [...iterateSessionCaptureRecords(readFileSync(outputPath))].filter((record) => record.kind === "frame");
    expect(kept.map(({ frame }) => frame.readUInt32LE(4))).toEqual([ticks[0]!, ticks[2]!, ticks[4]!, ticks[6]!, ticks[7]!]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("removes plain, gzip and zstd output when the source no longer matches its inspection", async () => {
  const root = mkdtempSync(join(tmpdir(), "capture-downsample-changed-"));
  try {
    const source = { gameId: "fm-2023" as const, records: records([fmFrame(0), fmFrame(10)]), createTelemetryParser: parser, lapIndexes: [] };
    const inspection = await inspectDownsampleRecording(source);
    const telemetry = inspection.streams[0]!.firstTelemetry;
    const missingLap = {
      lapId: 9, startOrdinal: 5, endOrdinal: 6, expectedRawByteOffset: 0, expectedRawFrameCount: 1,
      firstFrameOrdinal: 5, lastFrameOrdinal: 5, firstTelemetry: telemetry, lastTelemetry: telemetry, f1EndpointTelemetry: [],
    };
    for (const encoding of ["identity", "gzip", "zstd"] as const) {
      const outputPath = join(root, `changed-${encoding}.bin`);
      const options = { targetHz: 50 as const, outputPath, encoding };
      await expect(rewriteDownsampleRecording({ ...source, records: records([fmFrame(0)]) }, inspection, options)).rejects.toThrow("Source changed after inspection");
      await expect(rewriteDownsampleRecording(source, { ...inspection, streams: [] }, options)).rejects.toThrow("Missing inspected clock: 0:fm");
      await expect(
        rewriteDownsampleRecording(source, { ...inspection, laps: [missingLap] }, options),
      ).rejects.toThrow("Lap 9 boundary not retained");
      for (const suffix of ["", ".tmp", ".raw.tmp"]) expect(existsSync(`${outputPath}${suffix}`)).toBe(false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
