import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { inspectDownsampleRecording, rewriteDownsampleRecording } from "@raceiq/capture-downsampling";
import { F1_HEADER_SIZE, F1_PACKET_IDS, parseF1Header } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { omitF1MotionPlatformChannels } from "@raceiq/capture-formats/f1-2025/stored-frame";
import { decompressIfGzipSync, iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { SparseSessionRecorder } from "@raceiq/capture-formats/session/sparse-recorder";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { getRecordingFixture } from "@raceiq/test-support/recordings/fixtures";
import { readUdpDump } from "@raceiq/test-support/recordings/udp";
import { f1Parser } from "../../src/game-parser";

const FIXTURE = "f1-2025-2026-04-22T11-42-43-029Z.bin.gz";
/** The first lap boundary of the recording is near frame 28,950. */
const FRAMES = 29_500;
const FIRST_COMPARED_FRAME = 27_000;

let directory: string;
let original: Buffer[];
let before: { path: string; bytes: Buffer };
let after: { path: string; bytes: Buffer };

async function save(name: string, frames: readonly Buffer[]) {
  const path = join(directory, name);
  const recorder = new SparseSessionRecorder("f1-2025");
  recorder.start(path);
  recorder.writeMetaFrame();
  for (const frame of frames) recorder.writeRecord(frame);
  await recorder.stop();
  return { path, bytes: readFileSync(path) };
}

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "raceiq-f1-stored-motion-"));
  const fixture = getRecordingFixture(FIXTURE);
  if (!fixture) throw new Error(`Required recording not found: ${FIXTURE}`);
  original = readUdpDump(fixture, FRAMES);
  before = await save("before.bin", original);
  after = await save("after.bin", original.map(omitF1MotionPlatformChannels));
}, 60_000);
afterAll(() => rmSync(directory, { recursive: true, force: true }));

/** Parsed values after each MotionEx packet and at each lap change. */
function replay(frames: readonly Buffer[]): Array<{ index: number; packet: TelemetryPacket }> {
  const state = f1Parser.createParserState();
  const samples: Array<{ index: number; packet: TelemetryPacket }> = [];
  let lapNumber: number | undefined;
  for (const [index, frame] of frames.entries()) {
    if (index < FIRST_COMPARED_FRAME) {
      f1Parser.primeParserState(frame, state);
      continue;
    }
    const packet = f1Parser.tryParse(frame, state);
    if (!packet) continue;
    if (packet.LapNumber !== lapNumber || frame.readUInt8(6) === F1_PACKET_IDS.MOTION_EX) samples.push({ index, packet });
    lapNumber = packet.LapNumber;
  }
  return samples;
}

function lapStarts(frames: readonly Buffer[]): number[] {
  const starts: number[] = [];
  let lapNumber: number | undefined;
  for (const [index, frame] of frames.entries()) {
    const header = parseF1Header(frame);
    if (header.packetId !== F1_PACKET_IDS.LAP_DATA) continue;
    const current = frame.readUInt8(F1_HEADER_SIZE + header.playerCarIndex * 57 + 33);
    if (lapNumber !== undefined && current !== lapNumber) starts.push(index);
    lapNumber = current;
  }
  return starts;
}

describe("F1 recordings without motion-platform channels", () => {
  test("are smaller than the same recording with them, plain and compressed", () => {
    const sizes = {
      plain: [before.bytes.length, after.bytes.length],
      compressed: [gzipSync(before.bytes).length, gzipSync(after.bytes).length],
    };
    console.log(`F1 recording of ${FRAMES} packets, bytes before and after: ${JSON.stringify(sizes)}`);
    expect(sizes.plain[1]!).toBeLessThan(sizes.plain[0]!);
    expect(sizes.compressed[1]!).toBeLessThan(sizes.compressed[0]!);
  }, 60_000);

  test("replay the same telemetry and lap boundary as a recording that still has them", () => {
    const old = replay(readUdpDump(before.path));
    const current = replay(readUdpDump(after.path));
    expect(new Set(old.map(({ packet }) => packet.LapNumber))).toEqual(new Set([1, 2]));
    expect(current).toEqual(old);

    const moving = current.filter(({ packet }) => packet.Speed > 20);
    expect(moving.length).toBeGreaterThan(100);
    for (const read of [
      (packet: TelemetryPacket) => packet.PositionX,
      (packet: TelemetryPacket) => packet.f1!.motionEx!.wheelVertForceFL,
      (packet: TelemetryPacket) => packet.f1!.motionEx!.wheelSlipAngleFL,
      (packet: TelemetryPacket) => packet.f1!.motionEx!.wheelLatForceFL,
      (packet: TelemetryPacket) => packet.f1!.motionEx!.frontWheelsAngle,
    ]) expect(new Set(moving.map(({ packet }) => read(packet))).size).toBeGreaterThan(100);
  }, 60_000);

  test("can still be downsampled without losing the lap boundary or the kept channels", async () => {
    const [lapStart] = lapStarts(original);
    const stored = [...iterateSessionCaptureRecords(after.bytes, 0, { strict: true })].filter((record) => record.kind === "frame");
    const source = {
      gameId: "f1-2025" as const,
      records: async function* () {
        yield* stored;
      },
      createTelemetryParser: () => {
        const state = f1Parser.createParserState();
        return {
          parse(frame: Buffer) {
            f1Parser.primeParserState(frame, state);
            return true;
          },
          reset: () => state.reset(),
        };
      },
      lapIndexes: [{ lapId: 1, rawByteOffset: stored[lapStart!]!.offset, rawFrameCount: FRAMES - lapStart! }],
    };
    const outputPath = join(directory, "downsampled.bin");
    const result = await rewriteDownsampleRecording(source, await inspectDownsampleRecording(source), { targetHz: 50, outputPath, gzip: false });
    expect(result.frameCount).toBeLessThan(FRAMES);

    const lap = result.lapIndexes[0]!;
    const state = f1Parser.createParserState();
    let first: TelemetryPacket | null = null;
    let last: TelemetryPacket | null = null;
    const output = decompressIfGzipSync(readFileSync(outputPath));
    for (const record of iterateSessionCaptureRecords(output, 0, { strict: true })) {
      if (record.kind !== "frame") continue;
      const packet = f1Parser.tryParse(record.frame, state);
      if (record.offset < lap.rawByteOffset) continue;
      first ??= packet;
      last = packet ?? last;
    }
    expect(first?.LapNumber).toBe(2);
    expect(last?.f1?.motionEx).toEqual(replay(original).at(-1)!.packet.f1!.motionEx!);
  }, 60_000);
});
