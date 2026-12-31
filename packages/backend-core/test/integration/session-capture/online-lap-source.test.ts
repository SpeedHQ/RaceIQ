import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFrameLength, encodeMetaFrame, encodeSparseCaptureFormatFrame } from "@raceiq/capture-formats/session/framing";
import { F1_PACKET_IDS } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { iterateOnlineLapSourceRecords, type OnlineLapSource } from "../../../session-capture/online-source";
import { isRecordingOpen } from "../../../session-capture/open-recordings";

let directory = "";
beforeAll(async () => { directory = await mkdtemp(join(tmpdir(), "raceiq-online-lap-")); });
afterAll(() => rm(directory, { recursive: true, force: true }));

function f1Packet(packetId: number, value = 0): Buffer {
  const frame = Buffer.alloc(40, value);
  frame.writeUInt16LE(2025, 0);
  frame[6] = packetId;
  frame.writeBigUInt64LE(7n, 7);
  return frame;
}

function iracingFrame(frameType: number): Buffer {
  const frame = Buffer.alloc(16);
  frame.write("IRIQ", 0, "ascii");
  frame.writeUInt16LE(2, 4);
  frame[6] = frameType;
  frame.writeUInt32LE(4, 8);
  return frame;
}

const framed = (frames: readonly Buffer[]) => Buffer.concat(frames.flatMap((frame) => [encodeFrameLength(frame.length), frame]));

async function lapSource(gameId: "f1-2025" | "iracing", before: readonly Buffer[], lap: readonly Buffer[], options: { trailing?: number; cutBytes?: number; frameCount?: number } = {}): Promise<OnlineLapSource> {
  const rawFile = join(directory, `${crypto.randomUUID()}.bin`);
  const start = Buffer.concat([encodeMetaFrame(), encodeSparseCaptureFormatFrame(), framed(before)]);
  const bytes = Buffer.concat([start, framed(lap)]);
  await writeFile(rawFile, bytes.subarray(0, bytes.length - (options.cutBytes ?? 0)));
  return {
    lapId: 1, sessionId: 1, gameId, carId: "1", trackId: "2", lapGuid: "9a25770b-0285-4f04-a128-7277a5234760",
    originalActivityId: "activity", sourceRevision: "revision", ownerUserId: "owner", sourceKind: "native_capture",
    frameClock: "unknown", clockAnchor: null, sourceClock: { domain: "native", startMs: 0, endMs: 1 }, driverAttributionStints: [],
    capturedBinding: { id: "binding", gameId, sourceKind: "fixture", nativeIdentity: "driver", confirmation: "user_confirmed", revision: 1 },
    lapNumber: 1, lapTime: 1, sectorTimes: null, totalTimeMs: null, sectorTimesMs: null, recordedAt: null, createdAt: "2026-10-20 00:00:00",
    carSetup: null, tuneId: null, publicationIdentity: "publication", contextParts: [],
    capture: { rawFile, source: null, gameId, carId: "1", trackId: "2" },
    window: { startByteOffset: start.length, frameCount: options.frameCount ?? lap.length, trailingContextFrameCount: options.trailing ?? 0 },
  };
}

async function readInto(source: OnlineLapSource, sent: [string, Buffer][] = []) {
  for await (const { record, scope } of iterateOnlineLapSourceRecords(source)) {
    if (record.kind === "frame") sent.push([scope, record.frame]);
  }
  return sent;
}

const session = f1Packet(F1_PACKET_IDS.SESSION);
const oldLapData = f1Packet(F1_PACKET_IDS.LAP_DATA, 1);
const lapData = f1Packet(F1_PACKET_IDS.LAP_DATA, 2);
const participants = f1Packet(F1_PACKET_IDS.PARTICIPANTS);
const motion = [1, 2, 3, 4].map((value) => f1Packet(F1_PACKET_IDS.MOTION, value));
const f1Prefix = [session, oldLapData, participants, lapData, f1Packet(F1_PACKET_IDS.CAR_SETUP)];
const f1Context: [string, Buffer][] = [["context", session], ["context", participants], ["context", lapData]];

test("an F1 lap gets the newest packet of each kind first, and exactly its trailing frame after it", async () => {
  const source = await lapSource("f1-2025", f1Prefix, motion, { frameCount: 2, trailing: 1 });
  expect(await readInto(source)).toEqual([...f1Context, ["lap", motion[0]!], ["lap", motion[1]!], ["trailing_context", motion[2]!]]);
});

test("a lap at the start of its recording needs its own session data", async () => {
  const sessionFrame = iracingFrame(1);
  const update = iracingFrame(2);
  expect(await readInto(await lapSource("iracing", [], [sessionFrame, update]))).toEqual([["lap", sessionFrame], ["lap", update]]);
  for (const source of [await lapSource("iracing", [], [update]), await lapSource("f1-2025", [], motion), await lapSource("f1-2025", [session, lapData], motion)]) {
    await expect(readInto(source)).rejects.toMatchObject({ name: "OnlineLapSourceError", message: "source_context_unavailable" });
  }
});

test("a recording cut off inside a lap is refused after its whole frames", async () => {
  const lastFrameBytes = framed([motion[3]!]).length;
  for (const [cutBytes, message] of [[1, "source_context_unavailable"], [lastFrameBytes, "source_unavailable"]] as const) {
    const sent: [string, Buffer][] = [];
    await expect(readInto(await lapSource("f1-2025", f1Prefix, motion, { cutBytes }), sent)).rejects.toMatchObject({ name: "OnlineLapSourceError", message });
    expect(sent).toEqual([...f1Context, ["lap", motion[0]!], ["lap", motion[1]!], ["lap", motion[2]!]]);
  }
});

test("a reader that stops or is cancelled halfway closes the recording and keeps its own error", async () => {
  for (const [gameId, before, lap, stopAt] of [
    ["f1-2025", f1Prefix, motion, "lap"], ["f1-2025", f1Prefix, motion, "context"],
    ["iracing", [iracingFrame(1)], [iracingFrame(2)], "context"],
  ] as const) {
    const source = await lapSource(gameId, before, lap);
    const read = async (cancelled?: Error) => {
      for await (const { scope } of iterateOnlineLapSourceRecords(source)) {
        if (scope !== stopAt) continue;
        expect(isRecordingOpen(source.capture.rawFile)).toBe(true);
        if (cancelled) throw cancelled;
        break;
      }
    };
    await read();
    expect(isRecordingOpen(source.capture.rawFile)).toBe(false);
    await expect(read(new Error("Upload cancelled"))).rejects.toThrow("Upload cancelled");
    expect(isRecordingOpen(source.capture.rawFile)).toBe(false);
  }
});
