import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decompressIfGzipSync, encodeFrameLength, iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { inspectDownsampleRecording, rewriteDownsampleRecording } from "@raceiq/capture-downsampling";
import { f1Parser } from "../../src/game-parser";
import { describe, expect, test } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { parseF1Header } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { frame } from "../support/capture-frame";

function wireFrame(packetId: number, sessionTime: number, frameId: number, data: Buffer): Buffer {
  const buf = frame(data);
  buf.writeUInt16LE(2025, 0);
  buf[2] = 25;
  buf[3] = 1;
  buf[5] = 1;
  buf[6] = packetId;
  buf.writeBigUInt64LE(1n, 7);
  buf.writeFloatLE(sessionTime, 15);
  buf.writeUInt32LE(frameId, 19);
  buf.writeUInt32LE(frameId, 23);
  buf[27] = 0;
  buf[28] = 255;
  return buf;
}
describe("F1 telemetry contract", () => {
  test("downsample replay preserves F1 lap endpoint family state", async () => {
    const root = mkdtempSync(join(tmpdir(), "f1-downsample-replay-"));
    try {
      const sourceFrames: Buffer[] = [];
      const motionData = (position: number) => {
        const data = Buffer.alloc(60);
        data.writeFloatLE(position, 0);
        return data;
      };
      const telemetryData = (speed: number) => {
        const data = Buffer.alloc(60);
        data.writeUInt16LE(speed, 0);
        return data;
      };
      const motionExData = (angle: number) => {
        const data = Buffer.alloc(224);
        data.writeFloatLE(angle, 168);
        return data;
      };
      const add = (id: number, time: number, tick: number, data: Buffer) => sourceFrames.push(wireFrame(id, time, tick, data));
      add(0, 0, 0, motionData(0));
      add(1, 0, 0, Buffer.alloc(9));
      add(2, 0, 0, Buffer.alloc(57));
      add(6, 0, 0, telemetryData(100));
      add(13, 0, 0, motionExData(0));
      add(7, 0, 0, Buffer.alloc(55));
      for (let tick = 1; tick <= 11; tick++) {
        const time = tick * 0.011;
        add(0, time, tick, motionData(tick));
        add(6, time, tick, telemetryData(100 + tick));
        add(13, time, tick, motionExData(tick));
        add(2, time, tick, Buffer.alloc(57));
        add(7, time, tick, Buffer.alloc(55));
      }
      const source = {
        gameId: "f1-2025" as const,
        records: async function* () {
          let offset = 0;
          for (const frame of sourceFrames) {
            const endOffset = offset + encodeFrameLength(frame.length).length + frame.length;
            yield { kind: "frame" as const, offset, endOffset, frame };
            offset = endOffset;
          }
        },
        createTelemetryParser: () => {
          const state = f1Parser.createParserState();
          return {
            parse(frame: Buffer) {
              f1Parser.tryParse(frame, state);
              return f1Parser.canHandle(frame) && [0, 1, 2, 6, 7, 13].includes(parseF1Header(frame).packetId);
            },
            reset() {
              state.reset();
            },
          };
        },
        lapIndexes: [{ lapId: 1, rawByteOffset: 0, rawFrameCount: 56 }],
      };
      const outputPath = join(root, "replayed.bin");
      const inspection = await inspectDownsampleRecording(source);
      const result = await rewriteDownsampleRecording(source, inspection, { targetHz: 50, outputPath, encoding: "identity" });

      const replayState = f1Parser.createParserState();
      let endpoint: TelemetryPacket | null = null;
      const lap = result.lapIndexes[0]!;
      let replayedLapFrames = 0;
      for (const record of iterateSessionCaptureRecords(decompressIfGzipSync(readFileSync(outputPath)))) {
        if (record.kind !== "frame" || record.offset < lap.rawByteOffset) continue;
        const packet = f1Parser.tryParse(record.frame, replayState);
        if (packet) endpoint = packet;
        if (++replayedLapFrames === lap.rawFrameCount) break;
      }

      expect(endpoint?.PositionX).toBe(10);
      expect(endpoint?.Speed).toBeCloseTo(110 / 3.6);
      expect(endpoint?.f1?.motionEx?.frontWheelsAngle).toBe(10);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  test("downsample seeds first retained F1 lap sample from its preceding telemetry state", async () => {
    const root = mkdtempSync(join(tmpdir(), "f1-downsample-lap-seed-"));
    try {
      const sourceFrames: Buffer[] = [];
      const telemetryData = (speed: number) => {
        const data = Buffer.alloc(60);
        data.writeUInt16LE(speed, 0);
        return data;
      };
      const add = (id: number, time: number, tick: number, data: Buffer) => sourceFrames.push(wireFrame(id, time, tick, data));
      add(0, 0, 0, Buffer.alloc(60));
      add(1, 0, 0, Buffer.alloc(9));
      add(2, 0, 0, Buffer.alloc(57));
      add(6, 0, 0, telemetryData(100));
      add(6, 0.01, 1, telemetryData(200));
      add(2, 0.011, 2, Buffer.alloc(57));
      add(6, 0.02, 3, telemetryData(300));
      add(2, 0.021, 4, Buffer.alloc(57));
      add(6, 0.03, 5, telemetryData(400));
      add(2, 0.031, 6, Buffer.alloc(57));
      const lapOffset = sourceFrames.slice(0, 5).reduce((offset, value) => offset + encodeFrameLength(value.length).length + value.length, 0);
      const source = {
        gameId: "f1-2025" as const,
        records: async function* () {
          let offset = 0;
          for (const frame of sourceFrames) {
            const endOffset = offset + encodeFrameLength(frame.length).length + frame.length;
            yield { kind: "frame" as const, offset, endOffset, frame };
            offset = endOffset;
          }
        },
        createTelemetryParser: () => {
          const state = f1Parser.createParserState();
          return {
            parse(frame: Buffer) {
              f1Parser.tryParse(frame, state);
              return f1Parser.canHandle(frame);
            },
            reset() {
              state.reset();
            },
          };
        },
        lapIndexes: [{ lapId: 1, rawByteOffset: lapOffset, rawFrameCount: 5 }],
      };
      const outputPath = join(root, "replayed.bin");
      const inspection = await inspectDownsampleRecording(source);
      const result = await rewriteDownsampleRecording(source, inspection, { targetHz: 50, outputPath, encoding: "identity" });
      const replayState = f1Parser.createParserState();
      const lap = result.lapIndexes[0]!;
      let firstSample: TelemetryPacket | null = null;
      for (const record of iterateSessionCaptureRecords(decompressIfGzipSync(readFileSync(outputPath)))) {
        if (record.kind !== "frame") continue;
        if (record.offset < lap.rawByteOffset) {
          f1Parser.primeParserState(record.frame, replayState);
          continue;
        }
        firstSample = f1Parser.tryParse(record.frame, replayState) ?? firstSample;
        if (firstSample) break;
      }
      expect(firstSample?.Speed).toBeCloseTo(200 / 3.6);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
