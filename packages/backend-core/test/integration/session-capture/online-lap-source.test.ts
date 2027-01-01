import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFrameLength, encodeMetaFrame, encodeSparseCaptureFormatFrame } from "@raceiq/capture-formats/session/framing";
import { F1_PACKET_IDS } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { db } from "@raceiq/db";
import { claimLocalAccountOwner, getLocalAccountOwner } from "@raceiq/db/local-account-queries";
import { lapGuidReconciliation, laps, sessions } from "@raceiq/db/schema";
import type { DriverAttributionStint } from "@raceiq/shared/driver-attribution";
import { deleteSession } from "../../../db/session-queries";
import { iterateOnlineLapSourceRecords, readOnlineLapSource, type OnlineLapSource, type OnlineLapSourceHoldReason } from "../../../session-capture/online-source";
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

const held = (reason: OnlineLapSourceHoldReason) => ({ kind: "held" as const, reason });
const savedSessionIds: number[] = [];
afterEach(async () => {
  for (const id of savedSessionIds.splice(0)) await deleteSession(id);
});

async function localOwner(): Promise<string> {
  const existing = await getLocalAccountOwner();
  if (existing) return existing;
  const id = `online-lap-owner-${crypto.randomUUID()}`;
  await claimLocalAccountOwner(id);
  return id;
}

function driverStint(attribution: DriverAttributionStint["attribution"]): DriverAttributionStint {
  const native = { gameId: "f1-2025" as const, source: "fixture", sessionId: "7", clockDomain: "native" };
  return {
    ...native, startMs: 0, endMs: 60_000, evidenceValidUntilMs: 60_000, attribution, bindingRevision: 1,
    actor: { ...native, actorId: "driver", bindingScope: "session", observedAtMs: 0 },
    bindingSnapshot: { id: "binding", gameId: "f1-2025", sourceKind: "fixture", nativeIdentity: "driver", confirmation: "user_confirmed", revision: 1 },
  };
}

/** One saved F1 lap with its own lap file; the overrides describe what is wrong with it. */
async function savedLap(overrides: { session?: Partial<typeof sessions.$inferInsert>; lap?: Partial<typeof laps.$inferInsert>; manifestGameId?: string; chunk?: object } = {}) {
  const captureDirectory = await mkdtemp(join(directory, "saved-"));
  const captureFile = join(captureDirectory, "lap.bin");
  const manifestFile = join(captureDirectory, "manifest.json");
  const header = Buffer.concat([encodeMetaFrame(), encodeSparseCaptureFormatFrame()]);
  const bytes = Buffer.concat([header, framed(motion)]);
  const lapGuid = crypto.randomUUID();
  const originalActivityId = crypto.randomUUID();
  const originalSourceRevision = crypto.randomUUID();
  await writeFile(captureFile, bytes);
  await writeFile(manifestFile, JSON.stringify({
    version: 3, gameId: overrides.manifestGameId ?? "f1-2025", sourceRevision: originalSourceRevision, sourceByteLength: bytes.length - header.length, sourceRecordCount: motion.length,
    chunks: [{
      id: "lap-1", kind: "lap", lapId: "original", lapGuid, originalActivityId, originalSourceRevision, path: "lap.bin", byteLength: bytes.length,
      firstOrdinal: 0, recordCount: motion.length, sourceStart: 0, sourceEnd: motion.length, sourceByteStart: 0, sourceByteEnd: bytes.length - header.length,
      ownedFrameByteOffset: header.length, ownedFrameCount: motion.length, ...overrides.chunk,
    }],
  }));
  const [session] = await db.insert(sessions).values({
    carId: "1", trackId: "2", gameId: "f1-2025", ownership: "mine", ownerUserId: await localOwner(), nativeCaptureOrigin: true,
    originalActivityId, originalSourceRevision, captureLayoutVersion: 1, captureManifestFile: manifestFile, ...overrides.session,
  }).returning({ id: sessions.id });
  savedSessionIds.push(session!.id);
  const [lap] = await db.insert(laps).values({
    sessionId: session!.id, lapNumber: 1, lapTime: 60, isValid: true, lapGuid, captureChunkId: "lap-1",
    sourceClockDomain: "native", sourceLapStartMs: 0, sourceLapEndMs: 60_000, driverAttributionStints: [driverStint("Self")], ...overrides.lap,
  }).returning({ id: laps.id });
  await db.insert(lapGuidReconciliation).values({ lapId: lap!.id, lapGuid, sourceGuid: lapGuid, status: "resolved" });
  return { lapId: lap!.id, lapGuid, captureFile, bytes, headerLength: header.length };
}

test("a saved lap the local driver drove is ready to be sent", async () => {
  const { lapId, lapGuid, captureFile, headerLength } = await savedLap();
  expect(await readOnlineLapSource(lapId)).toMatchObject({ kind: "ready", source: {
    lapId, gameId: "f1-2025", carId: "1", trackId: "2", lapGuid, ownerUserId: await localOwner(), sourceKind: "native_capture",
    sourceClock: { domain: "native", startMs: 0, endMs: 60_000 }, capturedBinding: { nativeIdentity: "driver" }, contextParts: [],
    window: { startByteOffset: headerLength, frameCount: motion.length, trailingContextFrameCount: 0 }, capture: { rawFile: captureFile },
  } });
});

test("laps of an unsupported game, of someone else or of an unproven driver are held", async () => {
  const hold = async (reason: OnlineLapSourceHoldReason, overrides: Parameters<typeof savedLap>[0]) => {
    const { lapId } = await savedLap(overrides);
    expect(await readOnlineLapSource(lapId)).toEqual(held(reason));
  };
  await hold("unsupported_game", { session: { gameId: "fm-2023" } });
  await hold("unsupported_game", { session: { gameId: "unknown-game" } });
  await hold("lap_owner_conflict", { session: { ownership: "others" } });
  await hold("lap_owner_conflict", { session: { ownerUserId: "another-account" } });
  await hold("lap_owner_conflict", { session: { ownerUserId: null } });
  await hold("lap_owner_conflict", { session: { sourceAuthorUserId: "another-account" } });
  await hold("driver_identity_required", { lap: { driverAttributionStints: null } });
  await hold("driver_identity_required", { lap: { driverAttributionStints: [driverStint("Unknown")] } });
  await hold("driver_identity_required", { lap: { driverAttributionStints: [driverStint("Other")] } });
  await hold("driver_identity_required", { lap: { driverAttributionStints: [{ ...driverStint("Self"), bindingSnapshot: undefined }] } });
});

test("a lap whose recording is missing, cut off or describes another lap is held without naming the file", async () => {
  const saved = await savedLap();
  await writeFile(saved.captureFile, saved.bytes.subarray(0, -1));
  expect(await readOnlineLapSource(saved.lapId)).toEqual(held("source_unavailable"));
  await rm(saved.captureFile);
  expect(await readOnlineLapSource(saved.lapId)).toEqual(held("source_unavailable"));

  for (const overrides of [{ manifestGameId: "acc" }, { chunk: { originalSourceRevision: "another-revision" } }, { chunk: { sourceLapEndMs: 59_999 } }]) {
    const { lapId } = await savedLap(overrides);
    expect(await readOnlineLapSource(lapId)).toEqual(held("source_identity_unavailable"));
  }
});
