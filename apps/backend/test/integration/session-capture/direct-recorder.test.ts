import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { Effect } from "effect";
import { PreopenedFileWriter } from "@raceiq/capture-formats/session/preopened-file-writer";
import { verifyManifest } from "@raceiq/capture-splitting";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { ROOT_DIR } from "@raceiq/runtime-config/paths";
import { encodeMetaFrame, encodeFrameLength, encodeParserBootstrapFrame, iterateSessionCaptureRecords, iterateSessionFrames, META_FRAME_BYTES, readFramePrefix } from "@raceiq/capture-formats/session/framing";
import { isKunosSparseFrame } from "@raceiq/capture-formats/session/kunos-sparse";
import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import { ACC_PACKED_MAGIC, packTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import { encodeAccBroadcastCaptureRecord } from "@raceiq/capture-formats/acc/broadcast-capture";
import { readAMS2DumpFrames } from "@raceiq/capture-formats/ams2/dump";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { closeNativeOriginalActivitySource } from "@raceiq/db/original-activity-queries";
import { materializeParserInitializationPlan, parsePacket, resetParserState, subscribeParserSource, type ParserReplayLocator } from "@raceiq/backend-core/games/packet-dispatch";
import type { DetectorOwnershipTransition, DetectorOwnershipWindow } from "@raceiq/telemetry-core/processor/ordinal-engine";
import { DirectCaptureRecording } from "@raceiq/backend-core/session-capture/direct-recorder";
import { iterateSessionCaptureRecordsFromSource } from "@raceiq/backend-core/session-capture/source-loader";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { updateSessionRawFile } from "@raceiq/backend-core/db/session-queries";
import { initServerGameAdapters } from "../../../src/games/init";
import { eq } from "drizzle-orm";
import { runSessionCaptureMaintenanceNow } from "@raceiq/backend-core/session-capture/compressor";
import { buildLapsZip, importLapsZip } from "../../../src/laps/archive";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { encodeRaceRoomFrame } from "@raceiq/game-raceroom/frame";
import { R3E, snapshot } from "@raceiq/game-raceroom/test-support/snapshot";

const captures: DirectCaptureRecording[] = [];
const directories: string[] = [];
const sessionIds: number[] = [];
afterEach(async () => {
  await Promise.all(captures.splice(0).map((capture) => capture.stop().catch(() => {})));
  for (const sessionId of sessionIds.splice(0)) {
    await db.delete(laps).where(eq(laps.sessionId, sessionId)).run();
    await db.delete(sessions).where(eq(sessions.id, sessionId)).run();
  }
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function fixtureFrames(count = 4): Buffer[] {
  const fixture = gunzipSync(readFileSync(join(ROOT_DIR, "packages/test-fixtures/artifacts/sessions/fm-2023-2026-04-09T21-55-03-186Z.bin.gz")));
  return [...iterateSessionFrames(fixture)].slice(0, count);
}

function ownershipTransition(kind: DetectorOwnershipTransition["kind"], window: DetectorOwnershipWindow): DetectorOwnershipTransition {
  return { revision: window.revision, kind, window, state: { revision: window.revision, watermarkOffset: null, nextWindowStartOffset: null, windows: [] } };
}

function raceRoomFrame(fraction: number, timestampMs: number, controlType = 0): Buffer {
  const memory = snapshot(0, fraction);
  memory.writeInt32LE(controlType, R3E.control_type);
  return encodeRaceRoomFrame(memory, timestampMs, 1);
}

const RACEROOM_BOOTSTRAP_PAYLOAD = new Uint8Array([1, 0, 0, 0, 0]);

async function createRaceRoomCapture(name: string, notify: (event: Record<string, unknown>) => void = () => {}) {
  initServerGameAdapters();
  registerDriverProfileLapNotifier(() => {});
  resetParserState("raceroom");
  const directory = await mkdtemp(join(tmpdir(), `${name}-`));
  directories.push(directory);
  const manifestPath = join(directory, "capture-manifest.json");
  const session = await db.insert(sessions).values({ gameId: "raceroom", carId: "12829", trackId: "2520", rawFile: null }).returning({ id: sessions.id }).get();
  if (!session) throw new Error("Failed creating RaceRoom direct-recorder session fixture");
  sessionIds.push(session.id);
  const capture = new DirectCaptureRecording("raceroom", directory, manifestPath, { writerOptions: { maxBatchDelayMs: 0 } });
  captures.push(capture);
  await capture.ready;
  await capture.waitForStandby();
  capture.attachSession(session.id, Promise.resolve(), notify);
  return { directory, manifestPath, session, capture };
}

async function freshRaceRoomLocator(frame: Buffer, timestampMs: number): Promise<ParserReplayLocator> {
  resetParserState("raceroom");
  let locator: ParserReplayLocator | null = null;
  const unsubscribe = subscribeParserSource(input => { if (input.frame === frame) locator = input.locator; });
  parsePacket(frame, timestampMs);
  unsubscribe();
  if (!locator) throw new Error("RaceRoom parser locator unavailable for test frame");
  return locator;
}

async function startPromotedRaceRoomLap(capture: DirectCaptureRecording, frames: readonly Buffer[], timestamps: readonly number[]) {
  const startOffset = capture.getCurrentByteOffset();
  const locator = await freshRaceRoomLocator(frames[0]!, timestamps[0]!);
  capture.writeRecord(frames[0]!, timestamps[0]);
  const candidate: DetectorOwnershipWindow = {
    revision: 1, lapNumber: 1, startOffset, startOrdinal: 0,
    frameCount: 0, status: "provisional", trailingContextFrameCount: 0, bounded: true,
    preparationOnly: true, holdForResolution: true,
  };
  capture.processTransitions([ownershipTransition("candidate-start", candidate)], locator);
  for (let index = 1; index < frames.length; index++) capture.writeRecord(frames[index]!, timestamps[index]);
  const window: DetectorOwnershipWindow = { ...candidate, revision: 2, frameCount: frames.length, preparationOnly: undefined, holdForResolution: undefined };
  capture.processTransitions([ownershipTransition("window-start", window)], null);
  await capture.waitForStandby();
  return { startOffset, window };
}

async function verifyRaceRoomCapture(directory: string, manifestPath: string, frames: readonly Buffer[], timestamps: readonly number[]) {
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const sourceDirectory = await mkdtemp(join(tmpdir(), "raceiq-raceroom-verify-source-"));
  directories.push(sourceDirectory);
  const sourcePath = join(sourceDirectory, "source.bin");
  await writeFile(sourcePath, Buffer.concat([
    encodeMetaFrame(frames.length),
    ...frames.flatMap((frame, index) => [encodeFrameLength(frame.length, timestamps[index]), frame]),
  ]));
  expect(await Effect.runPromise(verifyManifest(sourcePath, directory, manifest, { gameId: "raceroom" }))).toEqual(manifest);
  return manifest;
}

async function unpublishRaceRoomCapture(sessionId: number, lapId: number): Promise<void> {
  await db.update(sessions).set({ captureManifestFile: null, captureLayoutVersion: null }).where(eq(sessions.id, sessionId)).run();
  await db.update(laps).set({ captureChunkId: null, sourceFrameStart: null, sourceFrameCount: null }).where(eq(laps.id, lapId)).run();
  await runSessionCaptureMaintenanceNow();
  expect(await db.select({
    captureManifestFile: sessions.captureManifestFile, captureLayoutVersion: sessions.captureLayoutVersion,
  }).from(sessions).where(eq(sessions.id, sessionId)).get()).toMatchObject({ captureManifestFile: expect.stringMatching(/capture-manifest\.json$/), captureLayoutVersion: 1 });
  expect(await db.select({
    captureChunkId: laps.captureChunkId, sourceFrameStart: laps.sourceFrameStart, sourceFrameCount: laps.sourceFrameCount,
  }).from(laps).where(eq(laps.id, lapId)).get()).toMatchObject({ captureChunkId: expect.any(String), sourceFrameStart: 0, sourceFrameCount: expect.any(Number) });
}

async function assertContextFreeRaceRoomAuxiliary(directory: string, chunk: { path: string; sourceRecordByteOffset?: number; recordCount: number; parserBootstrapHash?: string }, frames: readonly Buffer[], timestamps: readonly number[]): Promise<void> {
  expect(chunk.sourceRecordByteOffset).toBe(encodeMetaFrame().length + 16);
  expect(chunk.parserBootstrapHash).toBeUndefined();
  const records = [...iterateSessionCaptureRecords(await readFile(join(directory, chunk.path)), chunk.sourceRecordByteOffset, { strict: true })]
    .filter(record => record.kind === "frame").slice(0, chunk.recordCount);
  expect(records.map(record => record.frame)).toEqual([...frames]);
  expect(records.map(record => record.frameTimeMs)).toEqual([...timestamps]);
  const metadata = [...iterateSessionCaptureRecords(await readFile(join(directory, chunk.path)))]
    .filter(record => record.kind !== "frame");
  expect(metadata).toEqual([]);
}

interface AccSparseInput {
  frames: Buffer[];
  prefixes: Buffer[];
  locators: (ParserReplayLocator | null)[];
}

function createAccSparseInput(): AccSparseInput {
  const triplet = readKunosFrames("acc", join(ROOT_DIR, "packages/test-fixtures/artifacts/sessions/acc-2026-04-10T02-55-22-777Z.bin.gz"))[100]!;
  const frames = Array.from({ length: 9 }, (_, index) => {
    const physics = Buffer.from(triplet.physics);
    physics.writeInt32LE(index, 0);
    return packTriplet(ACC_PACKED_MAGIC, 1, 1, physics, triplet.graphics, triplet.staticData);
  });
  const prefixes = frames.map((_, index) => encodeAccBroadcastCaptureRecord({
    frameReceivedAtMs: 100 + index,
    events: index % 2 ? [{ sequence: index, receivedAtMs: 100 + index, kind: "datagram", payload: Buffer.alloc(index * 7, index) }] : [],
  }));
  const locators: (ParserReplayLocator | null)[] = [];
  const unsubscribe = subscribeParserSource((input) => { locators.push(input.locator); });
  try { for (const [index, frame] of frames.entries()) parsePacket(frame, 100 + index); }
  finally { unsubscribe(); }
  return { frames, prefixes, locators };
}

/** Records every frame, opening a lap window at each start and a new segment before the last frame. */
function recordAccLapWindows(capture: DirectCaptureRecording, { frames, prefixes, locators }: AccSparseInput, starts: number[]): number[] {
  const windows: DetectorOwnershipWindow[] = [];
  const sourceOffsets: number[] = [];
  for (const [index, frame] of frames.entries()) {
    if (index === 8) capture.writeSegmentBoundary();
    const offset = capture.writePrefixedRecord(frame, 100 + index, [prefixes[index]!]);
    sourceOffsets.push(offset);
    if (!starts.includes(index)) continue;
    const window: DetectorOwnershipWindow = { revision: index, lapNumber: windows.length + 1, startOffset: offset, startOrdinal: index, frameCount: 1, status: "provisional", trailingContextFrameCount: 0, bounded: true };
    windows.push(window);
    capture.processTransitions([ownershipTransition("window-start", window)], locators[index]!);
  }
  capture.processTransitions(windows.map((window) => ownershipTransition("window-abandoned", window)), null);
  return sourceOffsets;
}

/** Checks a chunk decodes to `expected` from every record offset and returns which stored frames are sparse. */
function expectChunkDecodes(bytes: Buffer, expected: Buffer[]): boolean[] {
  const records = [...iterateSessionCaptureRecords(bytes, undefined, { strict: true })].filter((record) => record.kind === "frame");
  for (const [index, { offset, frame }] of records.entries()) {
    expect(frame.equals(expected[index]!)).toBe(true);
    const sought = [...iterateSessionCaptureRecords(bytes, offset, { strict: true })].filter((record) => record.kind === "frame");
    expect(sought.map((record) => record.frame.equals(expected[index + sought.indexOf(record)]!))).toEqual(records.slice(index).map(() => true));
  }
  return records.map(({ offset }) => isKunosSparseFrame(bytes.subarray(offset + readFramePrefix(bytes, offset)!.prefixBytes)));
}

async function expectAccReplay(manifestPath: string, { frames, prefixes }: AccSparseInput, sourceOffsets: number[]): Promise<void> {
  const replayed: { offset: number; frame: Buffer }[] = [];
  const replayedPrefixes: Buffer[] = [];
  for await (const record of iterateSessionCaptureRecordsFromSource({
    rawFile: manifestPath, source: null, gameId: "acc", carId: "test-car", trackId: "test-track",
  }, { strict: true })) {
    if (record.kind === "frame") replayed.push({ offset: record.offset, frame: record.frame });
    else if (record.kind === "acc-broadcast") replayedPrefixes.push(Buffer.from(record.bytes));
  }
  expect(replayed.map(({ offset }) => offset)).toEqual(sourceOffsets);
  expect(replayed.map(({ frame }, index) => frame.equals(frames[index]!))).toEqual(frames.map(() => true));
  expect(replayedPrefixes).toEqual(prefixes);
}

describe("DirectCaptureRecording", () => {
  it("conserves raw parser-primer and native frames at native-wire source coordinates", async () => {
    const directory = await mkdtemp(join(tmpdir(), "raceiq-direct-capture-"));
    directories.push(directory);
    const capture = new DirectCaptureRecording("fm-2023", directory, join(directory, "capture-manifest.json"), { writerOptions: { maxBatchDelayMs: 0 } });
    captures.push(capture);
    await capture.ready;
    expect(capture.standbyReady).toBe(true);

    const [primerFrame, nativeFrame] = fixtureFrames();
    expect(primerFrame).toBeDefined(); expect(nativeFrame).toBeDefined();
    const bootstrap = encodeParserBootstrapFrame("fm-2023", new Uint8Array());
    const primer = Buffer.concat([encodeFrameLength(primerFrame!.length, 100), primerFrame!]);
    const parserPrefix = Buffer.concat([bootstrap, primer]);
    capture.writeRawCaptureBytes(parserPrefix);
    capture.writeRecord(nativeFrame!, 110);
    const expectedSourceBytes = META_FRAME_BYTES + parserPrefix.length + encodeFrameLength(nativeFrame!.length, 110).length + nativeFrame!.length;
    expect(capture.sourceBytes).toBe(expectedSourceBytes);
    expect(capture.sourceRecordCount).toBe(3);

    await capture.stop();
    const manifest = JSON.parse(await readFile(join(directory, "capture-manifest.json"), "utf8"));
    expect(manifest.sourceCoordinates).toBe("native-wire-v1");
    expect(manifest.sourceByteLength).toBe(expectedSourceBytes);
    expect(manifest.sourceRecordCount).toBe(3);
    const chunk = manifest.chunks[0]!;
    expect(chunk.sourceRecordByteOffset).toBe(META_FRAME_BYTES + 16);
    expect(chunk.parserBootstrapHash).toBe(createHash("sha256").update(new Uint8Array()).digest("hex"));
    expect(chunk.recordCount).toBe(3);
    const artifact = await readFile(join(directory, chunk.path));
    const recovered = [...iterateSessionCaptureRecords(artifact)].filter((record) => record.kind === "frame");
    expect(recovered.map((record) => record.frame)).toEqual([primerFrame, nativeFrame]);
    expect(recovered.map((record) => record.frameTimeMs)).toEqual([100, 110]);
    expect(capture.isSealed).toBe(true);
  });

  it("encodes ACC frames sparse across broadcast prefixes and decodes from later lap starts", async () => {
    initServerGameAdapters();
    resetParserState("acc");
    const directory = await mkdtemp(join(tmpdir(), "raceiq-direct-acc-sparse-"));
    directories.push(directory);
    const input = createAccSparseInput();

    const manifestPath = join(directory, "capture-manifest.json");
    const capture = new DirectCaptureRecording("acc", directory, manifestPath, { writerOptions: { maxBatchDelayMs: 0 } });
    captures.push(capture);
    await capture.ready;
    const sourceOffsets = recordAccLapWindows(capture, input, [2, 5]);
    await capture.stop();

    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    expect(manifest.chunks).toHaveLength(2);
    const storedSparse: boolean[][] = [];
    for (const [chunkIndex, firstFrame] of [0, 5].entries()) {
      const bytes = await readFile(join(directory, manifest.chunks[chunkIndex].path));
      storedSparse.push(expectChunkDecodes(bytes, input.frames.slice(firstFrame)));
    }
    expect(storedSparse).toEqual([[false, true, true, true, true, true], [false, true, true, false]]);

    await expectAccReplay(manifestPath, input, sourceOffsets);
  });

  it.each([true, false])("publishes delayed binding with stable source identity (native=%s) and reconstructs shared lap boundary once", async (nativeCaptureOrigin) => {
    initServerGameAdapters();
    const directory = await mkdtemp(join(tmpdir(), "raceiq-direct-boundary-"));
    directories.push(directory);
    const frames = fixtureFrames();
    const [lapAFrame, boundaryFrame] = frames;
    expect(lapAFrame).toBeDefined(); expect(boundaryFrame).toBeDefined();
    let locator: ParserReplayLocator | null = null;
    const unsubscribe = subscribeParserSource((input) => { if (input.frame === boundaryFrame) locator = input.locator; });
    for (const frame of frames) parsePacket(frame!, 100 + frames.indexOf(frame!));
    unsubscribe();
    expect(locator).not.toBeNull();

    const session = await db.insert(sessions).values({ gameId: "fm-2023", carId: "test-car", trackId: "test-track", rawFile: null, nativeCaptureOrigin, ownership: "mine", originalActivityId: randomUUID() }).returning({ id: sessions.id }).get();
    if (!session) throw new Error("Failed creating direct-recorder session fixture");
    sessionIds.push(session.id);
    const offsetA = META_FRAME_BYTES;
    const offsetB = offsetA + encodeFrameLength(lapAFrame!.length, 100).length + lapAFrame!.length;
    const rowA = await db.insert(laps).values({ sessionId: session.id, lapNumber: 1, lapTime: 60, isValid: true, rawByteOffset: offsetA, rawFrameCount: 1, lapGuid: randomUUID() }).returning({ id: laps.id }).get();
    const rowB = await db.insert(laps).values({ sessionId: session.id, lapNumber: 2, lapTime: 61, isValid: true, rawByteOffset: offsetB, rawFrameCount: 1, lapGuid: randomUUID() }).returning({ id: laps.id }).get();
    if (!rowA || !rowB) throw new Error("Failed creating direct-recorder lap fixtures");
    const manifestPath = join(directory, "capture-manifest.json");
    await updateSessionRawFile(session.id, manifestPath, "test-detector");
    const beforePublication = await getLapById(rowA.id);
    expect(beforePublication).toMatchObject({ telemetry: [], telemetryAvailable: false, standaloneCaptureReady: false });
    expect(beforePublication).not.toHaveProperty("parseError");

    let closedA!: () => void;
    const durableCloseA = new Promise<void>((resolve) => { closedA = resolve; });
    const capture = new DirectCaptureRecording("fm-2023", directory, manifestPath, {
      writerOptions: { maxBatchDelayMs: 0, onClosed: () => closedA() },
    });
    captures.push(capture);
    await capture.ready;
    const readyLapIds: unknown[] = [];
    capture.attachSession(session.id, Promise.resolve(), event => {
      if (event.type === "lap-capture-ready") readyLapIds.push(event.lapId);
    });
    capture.writeRecord(lapAFrame!, 100);
    const windowA: DetectorOwnershipWindow = { revision: 1, lapNumber: 1, startOffset: offsetA, startOrdinal: 0, frameCount: 1, status: "provisional", trailingContextFrameCount: 0, bounded: true };
    capture.processTransitions([ownershipTransition("window-start", windowA)], null);
    capture.writeRecord(boundaryFrame!, 101);
    const windowAFinal: DetectorOwnershipWindow = { ...windowA, revision: 2, status: "final", trailingContextFrameCount: 1 };
    const windowB: DetectorOwnershipWindow = { revision: 3, lapNumber: 2, startOffset: offsetB, startOrdinal: 1, frameCount: 1, status: "provisional", trailingContextFrameCount: 0, bounded: true };
    capture.processTransitions([ownershipTransition("window-finalized", windowAFinal), ownershipTransition("window-start", windowB)], locator);
    await durableCloseA;
    capture.bindLap({ sessionId: session.id, lapId: rowA.id, lapNumber: 1, startByteOffset: offsetA, frameCount: 1 });
    capture.processTransitions([ownershipTransition("final-incomplete", { ...windowB, revision: 4, status: "incomplete" })], null);
    capture.bindLap({ sessionId: session.id, lapId: rowB.id, lapNumber: 2, startByteOffset: offsetB, frameCount: 1 });
    await capture.stop();
    expect(readyLapIds).toEqual([rowA.id, rowB.id]);
    await writeFile(join(directory, "capture-manifest.json"), "{interrupted publication");
    await runSessionCaptureMaintenanceNow();

    const manifest = JSON.parse(await readFile(join(directory, "capture-manifest.json"), "utf8"));
    expect(manifest.sourceRecordCount).toBe(2);
    const lapChunks = manifest.chunks.filter((chunk: { kind: string }) => chunk.kind === "lap");
    expect(lapChunks).toHaveLength(2);
    const [chunkA, chunkB] = lapChunks;
    expect(chunkA).toMatchObject({ lapId: String(rowA.id), recordCount: 1, ownedFrameCount: 1, trailingContextFrameCount: 1 });
    expect(chunkB).toMatchObject({ lapId: String(rowB.id), recordCount: 1, ownedFrameCount: 1 });
    expect(chunkB.sourceRecordByteOffset).toBe(chunkB.ownedFrameByteOffset);
    const unpublishedRevision = await db.select({ revision: sessions.originalSourceRevision }).from(sessions).where(eq(sessions.id, session.id)).get();
    expect(unpublishedRevision?.revision).toBeNull();
    if (nativeCaptureOrigin) {
      expect(lapChunks.map((chunk: { originalSourceRevision?: string }) => chunk.originalSourceRevision)).toEqual([capture.sourceRevision, capture.sourceRevision]);
      await closeNativeOriginalActivitySource(session.id, { sourceRevision: capture.sourceRevision, lapCount: 2, gapCount: 0 });
      const finalized = await db.select({ revision: sessions.originalSourceRevision }).from(sessions).where(eq(sessions.id, session.id)).get();
      expect(lapChunks.every((chunk: { originalSourceRevision?: string }) => chunk.originalSourceRevision === finalized?.revision)).toBe(true);
    } else {
      expect(lapChunks.every((chunk: { originalSourceRevision?: string }) => chunk.originalSourceRevision === undefined)).toBe(true);
    }
    const bytesA = await readFile(join(directory, chunkA.path));
    const bytesB = await readFile(join(directory, chunkB.path));
    const recordsA = [...iterateSessionCaptureRecords(bytesA)].filter((record) => record.kind === "frame");
    const recordsB = [...iterateSessionCaptureRecords(bytesB, chunkB.sourceRecordByteOffset, { strict: true })].filter((record) => record.kind === "frame");
    expect(recordsA.at(-1)?.frame).toEqual(recordsB[0]?.frame);
    expect(recordsB[0]?.frame).toEqual(boundaryFrame);
    const publishedLaps = await db.select({ captureChunkId: laps.captureChunkId, sourceFrameStart: laps.sourceFrameStart, sourceFrameCount: laps.sourceFrameCount }).from(laps).where(eq(laps.sessionId, session.id)).all();
    expect(publishedLaps).toHaveLength(2);
    expect(publishedLaps.every((lap) => lap.captureChunkId !== null && lap.sourceFrameCount === 1)).toBe(true);
    expect(publishedLaps.map((lap) => lap.sourceFrameStart)).toEqual([0, 1]);
    const publishedSession = await db.select({
      rawFile: sessions.rawFile, captureManifestFile: sessions.captureManifestFile,
      captureLayoutVersion: sessions.captureLayoutVersion,
    }).from(sessions).where(eq(sessions.id, session.id)).get();
    expect(publishedSession).toEqual({
      rawFile: join(directory, "capture-manifest.json"),
      captureManifestFile: join(directory, "capture-manifest.json"), captureLayoutVersion: 1,
    });
    const replayFrames: Buffer[] = [];
    for await (const record of iterateSessionCaptureRecordsFromSource({
      rawFile: publishedSession!.rawFile!, source: null, gameId: "fm-2023",
      carId: "test-car", trackId: "test-track",
    }, { strict: true })) {
      if (record.kind === "frame") replayFrames.push(record.frame);
    }
    expect(replayFrames).toEqual([lapAFrame!, boundaryFrame!]);

  });
  it.each([0, 1])("publishes a finished lap with no following lap start before the session stops (trailing frames: %p)", async (trailing) => {
    initServerGameAdapters();
    resetParserState("fm-2023");
    const directory = await mkdtemp(join(tmpdir(), "raceiq-direct-unfollowed-"));
    directories.push(directory);
    const frames = fixtureFrames(3);
    const finishFrame = frames[1]!;
    let locator: ParserReplayLocator | null = null;
    const unsubscribe = subscribeParserSource((input) => { if (input.frame === finishFrame) locator = input.locator; });
    for (const [index, frame] of frames.entries()) parsePacket(frame, 100 + index);
    unsubscribe();
    expect(locator).not.toBeNull();

    const session = await db.insert(sessions).values({ gameId: "fm-2023", carId: "test-car", trackId: "test-track", rawFile: null }).returning({ id: sessions.id }).get();
    if (!session) throw new Error("Failed creating direct-recorder session fixture");
    sessionIds.push(session.id);
    const ownedFrames = 2 - trailing;
    const lap = await db.insert(laps).values({ sessionId: session.id, lapNumber: 1, lapTime: 60, isValid: true, rawByteOffset: META_FRAME_BYTES, rawFrameCount: ownedFrames }).returning({ id: laps.id }).get();
    if (!lap) throw new Error("Failed creating direct-recorder lap fixture");
    const manifestPath = join(directory, "capture-manifest.json");
    const capture = new DirectCaptureRecording("fm-2023", directory, manifestPath, { writerOptions: { maxBatchDelayMs: 0 } });
    captures.push(capture);
    await capture.ready;
    const { promise: lapReady, resolve: resolveLapReady } = Promise.withResolvers<unknown>();
    capture.attachSession(session.id, Promise.resolve(), (event) => { if (event.type === "lap-capture-ready") resolveLapReady(event.lapId); });

    capture.writeRecord(frames[0]!, 100);
    const window: DetectorOwnershipWindow = { revision: 1, lapNumber: 1, startOffset: META_FRAME_BYTES, startOrdinal: 0, frameCount: 1, status: "provisional", trailingContextFrameCount: 0, bounded: true };
    capture.processTransitions([ownershipTransition("window-start", window)], null);
    capture.writeRecord(finishFrame, 101);
    capture.processTransitions([ownershipTransition("window-finalized", { ...window, revision: 2, frameCount: ownedFrames, status: "final", trailingContextFrameCount: trailing })], locator);
    capture.bindLap({ sessionId: session.id, lapId: lap.id, lapNumber: 1, startByteOffset: META_FRAME_BYTES, frameCount: ownedFrames });

    expect(await lapReady).toBe(lap.id);
    expect(capture.isLapReady(lap.id)).toBe(true);
    expect(await db.select({ sourceFrameCount: laps.sourceFrameCount }).from(laps).where(eq(laps.id, lap.id)).get()).toEqual({ sourceFrameCount: ownedFrames });

    capture.writeRecord(frames[2]!, 102);
    await capture.stop();
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    expect(manifest.sourceRecordCount).toBe(3);
    expect(manifest.chunks.map((chunk: { kind: string }) => chunk.kind)).toEqual(["lap", "auxiliary"]);
    const replayFrames: Buffer[] = [];
    for await (const record of iterateSessionCaptureRecordsFromSource({
      rawFile: manifestPath, source: null, gameId: "fm-2023", carId: "test-car", trackId: "test-track",
    }, { strict: true })) {
      if (record.kind === "frame") replayFrames.push(record.frame);
    }
    expect(replayFrames).toEqual(frames);
  });
  it("replays a bound direct capture after its manifest was registered early", async () => {
    initServerGameAdapters();
    const directory = await mkdtemp(join(tmpdir(), "raceiq-direct-replay-"));
    directories.push(directory);
    const frames = fixtureFrames(260);
    const session = await db.insert(sessions).values({ gameId: "fm-2023", carId: "test-car", trackId: "test-track", rawFile: null }).returning({ id: sessions.id }).get();
    if (!session) throw new Error("Failed creating direct-replay session fixture");
    sessionIds.push(session.id);
    const startByteOffset = META_FRAME_BYTES;
    const lap = await db.insert(laps).values({
      sessionId: session.id, lapNumber: 1, lapTime: 60, isValid: true,
      rawByteOffset: startByteOffset, rawFrameCount: frames.length,
    }).returning({ id: laps.id }).get();
    if (!lap) throw new Error("Failed creating direct-replay lap fixture");

    const manifestPath = join(directory, "capture-manifest.json");
    await updateSessionRawFile(session.id, manifestPath, "test-detector");
    const pending = await getLapById(lap.id);
    expect(pending).toMatchObject({ telemetry: [], telemetryAvailable: false, standaloneCaptureReady: false });
    expect(pending).not.toHaveProperty("parseError");

    const capture = new DirectCaptureRecording("fm-2023", directory, manifestPath, { writerOptions: { maxBatchDelayMs: 0 } });
    captures.push(capture);
    await capture.ready;
    capture.attachSession(session.id, Promise.resolve(), () => {});
    const window: DetectorOwnershipWindow = {
      revision: 1, lapNumber: 1, startOffset: startByteOffset, startOrdinal: 0,
      frameCount: frames.length, status: "provisional", trailingContextFrameCount: 0, bounded: true,
    };
    capture.writeRecord(frames[0]!, 100);
    capture.processTransitions([ownershipTransition("window-start", window)], null);
    for (let index = 1; index < frames.length; index++) capture.writeRecord(frames[index]!, 100 + index);
    capture.processTransitions([ownershipTransition("window-finalized", { ...window, revision: 2, status: "final" })], null);
    capture.bindLap({ sessionId: session.id, lapId: lap.id, lapNumber: 1, startByteOffset, frameCount: frames.length });
    await capture.stop();

    const replayed = await getLapById(lap.id);
    expect(replayed).toMatchObject({ telemetryAvailable: true, standaloneCaptureReady: true });
    expect(replayed).not.toHaveProperty("parseError");
    expect(replayed?.telemetry.length).toBeGreaterThan(0);
  });
  it.each([false, true])("verifies AMS2 rotation after abandoning the opening window (rotated window abandoned: %p)", async (abandonRotatedWindow) => {
    initServerGameAdapters();
    resetParserState("ams2");
    const directory = await mkdtemp(join(tmpdir(), "raceiq-direct-abandoned-opening-"));
    directories.push(directory);
    const frames: Buffer[] = [];
    for await (const frame of readAMS2DumpFrames(join(ROOT_DIR, "packages/test-fixtures/artifacts/sessions/ams2-time-trial.bin.gz"))) {
      frames.push(frame);
      if (frames.length === 4) break;
    }
    let locator: ParserReplayLocator | null = null;
    const unsubscribe = subscribeParserSource(input => { if (input.frame === frames[2]) locator = input.locator; });
    for (const [index, frame] of frames.entries()) parsePacket(frame, 100 + index);
    unsubscribe();
    expect(locator).not.toBeNull();
    const manifestPath = join(directory, "capture-manifest.json");
    const session = await db.insert(sessions).values({ gameId: "ams2", carId: "test-car", trackId: "test-track", rawFile: null }).returning({ id: sessions.id }).get();
    if (!session) throw new Error("Failed creating abandoned-opening session fixture");
    sessionIds.push(session.id);
    const boundaryOffset = META_FRAME_BYTES + frames.slice(0, 2).reduce((bytes, frame, index) => bytes + encodeFrameLength(frame.length, 100 + index).length + frame.length, 0);
    const lap = await db.insert(laps).values({ sessionId: session.id, lapNumber: 1, lapTime: 60, isValid: true, rawByteOffset: boundaryOffset, rawFrameCount: 2 }).returning({ id: laps.id }).get();
    if (!lap) throw new Error("Failed creating abandoned-opening lap fixture");
    const capture = new DirectCaptureRecording("ams2", directory, manifestPath);
    captures.push(capture);
    await capture.ready;
    capture.attachSession(session.id, Promise.resolve(), () => {});
    capture.writeRecord(frames[0]!, 100);
    const opening: DetectorOwnershipWindow = { revision: 1, lapNumber: 1, startOffset: META_FRAME_BYTES, startOrdinal: 0, frameCount: 1, status: "provisional", trailingContextFrameCount: 0, bounded: true };
    capture.processTransitions([ownershipTransition("window-start", opening)], null);
    expect(capture.rotationCount).toBe(0);
    capture.writeRecord(frames[1]!, 101);
    capture.writeRecord(frames[2]!, 102);
    const timed: DetectorOwnershipWindow = { ...opening, revision: 3, startOffset: boundaryOffset, startOrdinal: 2 };
    capture.processTransitions([ownershipTransition("window-abandoned", { ...opening, revision: 2, frameCount: 2 })], null);
    if (abandonRotatedWindow) {
      capture.processTransitions([ownershipTransition("candidate-start", { ...timed, frameCount: 0, preparationOnly: true })], locator);
      capture.writeRecord(frames[3]!, 103);
      capture.processTransitions([ownershipTransition("window-start", { ...timed, revision: 4, frameCount: 2 })], null);
    } else {
      capture.processTransitions([ownershipTransition("window-start", timed)], locator);
      capture.writeRecord(frames[3]!, 103);
    }
    if (abandonRotatedWindow) {
      capture.processTransitions([ownershipTransition("window-abandoned", { ...timed, revision: 5, frameCount: 2 })], null);
    } else {
      capture.processTransitions([ownershipTransition("window-finalized", { ...timed, revision: 4, frameCount: 2, status: "final" })], null);
      capture.bindLap({ sessionId: session.id, lapId: lap.id, lapNumber: 1, startByteOffset: boundaryOffset, frameCount: 2 });
    }
    await capture.stop();
    expect(capture.rotationCount).toBe(1);
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    expect(manifest.chunks).toHaveLength(2);
    expect(manifest.chunks[0]).toMatchObject({ kind: "auxiliary", recordCount: 2, sourceByteStart: META_FRAME_BYTES, sourceByteEnd: boundaryOffset, trailingContextFrameCount: abandonRotatedWindow ? 2 : 1 });
    const sourcePath = join(directory, "source.bin");
    await writeFile(sourcePath, Buffer.concat([encodeMetaFrame(frames.length),
      ...frames.flatMap((frame, index) => [encodeFrameLength(frame.length, 100 + index), frame]),
    ]));
    expect(await Effect.runPromise(verifyManifest(sourcePath, directory, manifest, { gameId: "ams2" }))).toEqual(manifest);
    await expect(Effect.runPromise(verifyManifest(sourcePath, directory, { ...manifest, gameId: "fm-2023" }))).rejects.toThrow("auxiliary chunk has lap metadata");
    const chunk = manifest.chunks[1];
    const chunkPath = join(directory, chunk.path);
    const chunkBytes = await readFile(chunkPath);
    const prefix = [...iterateSessionCaptureRecords(chunkBytes, undefined, { strict: true })];
    const contextFrame = prefix.find(record => record.kind === "frame" && record.offset < chunk.sourceRecordByteOffset);
    if (!contextFrame || contextFrame.kind !== "frame") throw new Error("Expected a recorder-generated parser context frame");
    const corrupted = Buffer.from(chunkBytes);
    corrupted[contextFrame.endOffset - 1] = corrupted[contextFrame.endOffset - 1]! ^ 1;
    await writeFile(chunkPath, corrupted);
    try {
      await expect(Effect.runPromise(verifyManifest(sourcePath, directory, manifest, { gameId: "ams2" }))).rejects.toThrow("parser context does not match source");
    } finally {
      await writeFile(chunkPath, chunkBytes);
    }

    if (abandonRotatedWindow) {
      expect(chunk).toMatchObject({ kind: "auxiliary", sourceByteStart: boundaryOffset });
      expect(chunk.parserBootstrapHash).toMatch(/^[a-f0-9]{64}$/);
      const invalidOwnership = structuredClone(manifest);
      invalidOwnership.chunks[1].ownedFrameCount = 1;
      await expect(Effect.runPromise(verifyManifest(sourcePath, directory, invalidOwnership, { gameId: "ams2" }))).rejects.toThrow("auxiliary chunk has lap metadata");
      const invalidTrailing = structuredClone(manifest);
      invalidTrailing.chunks[1].trailingContextFrameCount = 1;
      await expect(Effect.runPromise(verifyManifest(sourcePath, directory, invalidTrailing, { gameId: "ams2" }))).rejects.toThrow("trailing context mismatch");
      invalidTrailing.chunks[1].trailingContextFrameCount = 1_201;
      await expect(Effect.runPromise(verifyManifest(sourcePath, directory, invalidTrailing, { gameId: "ams2" }))).rejects.toThrow("auxiliary chunk has lap metadata");
      return;
    }
    expect(chunk).toMatchObject({ kind: "lap", lapId: String(lap.id), recordCount: 2, ownedFrameCount: 2, sourceByteStart: boundaryOffset, firstOrdinal: 2 });
    const records = [...iterateSessionCaptureRecords(await readFile(join(directory, chunk.path)), chunk.sourceRecordByteOffset, { strict: true })].filter(record => record.kind === "frame");
    expect(records.map(record => record.frame)).toEqual(frames.slice(2));
    expect(records.map(record => record.frameTimeMs)).toEqual([102, 103]);
    await writeFile(manifestPath, "{interrupted publication");
    await runSessionCaptureMaintenanceNow();
    expect(JSON.parse(await readFile(manifestPath, "utf8"))).toEqual(manifest);
    const published = await db.select().from(laps).where(eq(laps.id, lap.id)).get();
    expect(published).toMatchObject({ captureChunkId: chunk.id, sourceFrameStart: 2, sourceFrameCount: 2, rawByteOffset: boundaryOffset });
  });
  it("promotes a previously announced boundary without rotating or losing later native frames", async () => {
    const directory = await mkdtemp(join(tmpdir(), "raceiq-direct-promotion-"));
    directories.push(directory);
    const capture = new DirectCaptureRecording("fm-2023", directory, join(directory, "capture-manifest.json"));
    captures.push(capture);
    await capture.ready;
    const frames = fixtureFrames().slice(0, 2);
    capture.writeRecord(frames[0]!, 100);
    const window: DetectorOwnershipWindow = {
      revision: 1, lapNumber: 1, startOffset: META_FRAME_BYTES, startOrdinal: 0,
      frameCount: 1, status: "provisional", trailingContextFrameCount: 0, bounded: true,
    };
    capture.processTransitions([ownershipTransition("window-start", window)], null);
    capture.writeRecord(frames[1]!, 101);
    capture.processTransitions([ownershipTransition("window-start", { ...window, revision: 2 })], null);
    capture.processTransitions([ownershipTransition("window-abandoned", { ...window, revision: 3, frameCount: 2 })], null);
    await capture.stop();
    const manifest = JSON.parse(await readFile(join(directory, "capture-manifest.json"), "utf8"));
    expect(manifest.chunks).toHaveLength(1);
    const artifact = await readFile(join(directory, manifest.chunks[0].path));
    const recorded = [...iterateSessionCaptureRecords(artifact)].filter(record => record.kind === "frame");
    expect(recorded.map(record => record.frame)).toEqual(frames);
    expect(recorded.map(record => record.frameTimeMs)).toEqual([100, 101]);
    expect(manifest.chunks[0].recordCount).toBe(2);
  });
  it("ignores a window announced for the frame after the last captured one", async () => {
    const directory = await mkdtemp(join(tmpdir(), "raceiq-direct-uncaptured-"));
    directories.push(directory);
    const capture = new DirectCaptureRecording("fm-2023", directory, join(directory, "capture-manifest.json"));
    captures.push(capture);
    await capture.ready;
    const frames = fixtureFrames().slice(0, 2);
    capture.writeRecord(frames[0]!, 100);
    const window: DetectorOwnershipWindow = {
      revision: 1, lapNumber: 1, startOffset: META_FRAME_BYTES, startOrdinal: 1,
      frameCount: 1, status: "provisional", trailingContextFrameCount: 0, bounded: true,
    };
    capture.processTransitions([ownershipTransition("window-start", window)], null);
    capture.processTransitions([ownershipTransition("window-finalized", { ...window, revision: 2, status: "final" })], null);
    capture.writeRecord(frames[1]!, 101);
    expect(capture.error).toBeNull();
    await capture.stop();
    const manifest = JSON.parse(await readFile(join(directory, "capture-manifest.json"), "utf8"));
    expect(manifest.chunks).toHaveLength(1);
    expect(manifest.chunks[0]).toMatchObject({ kind: "auxiliary", recordCount: 2 });
  });
  it.each([
    { name: "starts at an unknown offset", kind: "window-start", startOffset: 999, startOrdinal: 0, error: "Ownership start offset 999 is not a captured native frame" },
    { name: "starts at another ordinal", kind: "window-start", startOffset: META_FRAME_BYTES, startOrdinal: 5, error: "Ownership start ordinal does not match captured native frame" },
    { name: "ends without a start", kind: "window-finalized", startOffset: META_FRAME_BYTES, startOrdinal: 0, error: `Authoritative ownership lacks recorded start ${META_FRAME_BYTES}` },
  ] as const)("fails the recording when a window $name", async ({ kind, startOffset, startOrdinal, error }) => {
    const directory = await mkdtemp(join(tmpdir(), "raceiq-direct-invalid-"));
    directories.push(directory);
    const capture = new DirectCaptureRecording("fm-2023", directory, join(directory, "capture-manifest.json"));
    captures.push(capture);
    await capture.ready;
    capture.writeRecord(fixtureFrames()[0]!, 100);
    capture.processTransitions([ownershipTransition(kind, {
      revision: 1, lapNumber: 1, startOffset, startOrdinal,
      frameCount: 1, status: "provisional", trailingContextFrameCount: 0, bounded: true,
    })], null);
    expect(capture.error?.message).toBe(error);
  });
  it("keeps rejected preparation candidate frames in the continuing auxiliary source", async () => {
    initServerGameAdapters();
    const directory = await mkdtemp(join(tmpdir(), "raceiq-direct-candidate-"));
    directories.push(directory);
    const frames = fixtureFrames();
    let locator: ParserReplayLocator | null = null;
    const unsubscribe = subscribeParserSource(input => { if (input.frame === frames[0]) locator = input.locator; });
    parsePacket(frames[0]!, 100);
    unsubscribe();
    const capture = new DirectCaptureRecording("fm-2023", directory, join(directory, "capture-manifest.json"));
    captures.push(capture);
    await capture.ready;
    capture.writeRecord(frames[0]!, 100);
    const candidate: DetectorOwnershipWindow = {
      revision: 1, lapNumber: 2, startOffset: META_FRAME_BYTES, startOrdinal: 0,
      frameCount: 0, status: "provisional", trailingContextFrameCount: 0, bounded: true,
      preparationOnly: true, holdForResolution: true,
    };
    capture.processTransitions([ownershipTransition("candidate-start", candidate)], locator);
    capture.writeRecord(frames[1]!, 101);
    capture.processTransitions([ownershipTransition("window-abandoned", { ...candidate, revision: 2, frameCount: 1 })], null);
    await capture.stop();
    const manifest = JSON.parse(await readFile(join(directory, "capture-manifest.json"), "utf8"));
    expect(manifest.sourceRecordCount).toBe(2);
    expect(manifest.chunks).toHaveLength(1);
    expect(manifest.chunks[0]).toMatchObject({ kind: "auxiliary", recordCount: 2 });
    const framesBySource = [];
    for (const chunk of manifest.chunks) {
      const artifact = await readFile(join(directory, chunk.path));
      const records = [...iterateSessionCaptureRecords(artifact, chunk.sourceRecordByteOffset, { strict: true })]
        .filter(record => record.kind === "frame").slice(0, chunk.recordCount);
      framesBySource.push(...records.map(record => record.frame));
    }
    expect(framesBySource).toEqual(frames.slice(0, 2));
  });
  it("promotes retained candidate suffix at its original ordinal", async () => {
    initServerGameAdapters();
    const directory = await mkdtemp(join(tmpdir(), "raceiq-direct-promotion-"));
    directories.push(directory);
    const frames = fixtureFrames();
    let locator: ParserReplayLocator | null = null;
    const unsubscribe = subscribeParserSource(input => { if (input.frame === frames[0]) locator = input.locator; });
    parsePacket(frames[0]!, 100);
    unsubscribe();
    const capture = new DirectCaptureRecording("fm-2023", directory, join(directory, "capture-manifest.json"));
    captures.push(capture);
    await capture.ready;
    capture.writeRecord(frames[0]!, 100);
    const candidate: DetectorOwnershipWindow = {
      revision: 1, lapNumber: 2, startOffset: META_FRAME_BYTES, startOrdinal: 0,
      frameCount: 0, status: "provisional", trailingContextFrameCount: 0, bounded: true,
      preparationOnly: true, holdForResolution: true,
    };
    capture.processTransitions([ownershipTransition("candidate-start", candidate)], locator);
    capture.writeRecord(frames[1]!, 101);
    capture.writeRecord(frames[2]!, 102);
    const promoted = { ...candidate, revision: 2, frameCount: 3, preparationOnly: undefined, holdForResolution: undefined };
    capture.processTransitions([ownershipTransition("window-start", promoted)], null);
    capture.processTransitions([ownershipTransition("window-abandoned", { ...promoted, revision: 3 })], null);
    await capture.stop();
    const manifest = JSON.parse(await readFile(join(directory, "capture-manifest.json"), "utf8"));
    expect(manifest.sourceRecordCount).toBe(3);
    expect(manifest.chunks.reduce((count: number, chunk: { recordCount: number }) => count + chunk.recordCount, 0)).toBe(3);
    expect(manifest.chunks.map((chunk: { kind: string }) => chunk.kind)).toEqual(["auxiliary", "auxiliary"]);
    const framesBySource = [];
    for (const chunk of manifest.chunks) {
      const artifact = await readFile(join(directory, chunk.path));
      const records = [...iterateSessionCaptureRecords(artifact, chunk.sourceRecordByteOffset, { strict: true })]
        .filter(record => record.kind === "frame").slice(0, chunk.recordCount);
      framesBySource.push(...records.map(record => record.frame));
    }
    expect(framesBySource).toEqual(frames.slice(0, 3));
  });

  it("promotes a delayed lap start after a newer window supersedes an earlier candidate", async () => {
    const directory = await mkdtemp(join(tmpdir(), "raceiq-direct-superseded-"));
    directories.push(directory);
    const manifestPath = join(directory, "capture-manifest.json");
    const capture = new DirectCaptureRecording("fm-2023", directory, manifestPath);
    captures.push(capture);
    await capture.ready;
    const session = await db.insert(sessions).values({ gameId: "fm-2023", carId: "test-car", trackId: "test-track" }).returning({ id: sessions.id }).get();
    sessionIds.push(session.id);
    capture.attachSession(session.id, Promise.resolve(), () => {});
    const frames = fixtureFrames();
    const first: DetectorOwnershipWindow = {
      revision: 1, lapNumber: 1, startOffset: capture.getCurrentByteOffset(), startOrdinal: 0,
      frameCount: 0, preparationOnly: true, status: "provisional", trailingContextFrameCount: 0, bounded: true,
    };
    capture.writeRecord(frames[0]!, 100);
    capture.processTransitions([ownershipTransition("candidate-start", first)], null);
    const confirmed = { ...first, revision: 2, startOffset: capture.getCurrentByteOffset(), startOrdinal: 1, preparationOnly: undefined, frameCount: 1 };
    capture.writeRecord(frames[1]!, 101);
    capture.processTransitions([ownershipTransition("window-start", confirmed)], null);

    const startOffset = capture.getCurrentByteOffset();
    const candidate = { ...first, revision: 3, lapNumber: 2, startOffset, startOrdinal: 2 };
    initServerGameAdapters();
    let locator: ParserReplayLocator | null = null;
    const unsubscribe = subscribeParserSource(input => { if (input.frame === frames[2]) locator = input.locator; });
    parsePacket(frames[2]!, 102);
    unsubscribe();
    capture.writeRecord(frames[2]!, 102);
    capture.processTransitions([ownershipTransition("candidate-start", candidate)], locator);
    capture.processTransitions([ownershipTransition("window-abandoned", { ...confirmed, revision: 4 })], null);
    capture.writeRecord(frames[3]!, 103);
    const promoted = { ...candidate, revision: 5, preparationOnly: undefined, frameCount: 2 };
    capture.processTransitions([ownershipTransition("window-start", promoted)], null);
    const lap = await db.insert(laps).values({
      sessionId: session.id, lapNumber: 2, lapTime: 61, isValid: true, rawByteOffset: startOffset, rawFrameCount: 2,
    }).returning({ id: laps.id }).get();
    capture.bindLap({ sessionId: session.id, lapId: lap.id, lapNumber: 2, startByteOffset: startOffset, frameCount: 2 });
    capture.processTransitions([ownershipTransition("window-finalized", { ...promoted, revision: 6, status: "final" })], null);
    await capture.stop();

    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const chunk = manifest.chunks.at(-1);
    expect(chunk).toMatchObject({ kind: "lap", lapId: String(lap.id), sourceByteStart: startOffset, ownedFrameCount: 2 });
    const artifact = await readFile(join(directory, chunk.path));
    const records = [...iterateSessionCaptureRecords(artifact, chunk.ownedFrameByteOffset, { strict: true })];
    expect(records.filter(record => record.kind === "frame").map(record => record.frame)).toEqual(frames.slice(2));
  });

  it("keeps recording when a speculative start outlives the retention window", async () => {
    const directory = await mkdtemp(join(tmpdir(), "raceiq-direct-stale-candidate-"));
    directories.push(directory);
    const manifestPath = join(directory, "capture-manifest.json");
    const capture = new DirectCaptureRecording("fm-2023", directory, manifestPath);
    captures.push(capture);
    await capture.ready;
    const session = await db.insert(sessions).values({ gameId: "fm-2023", carId: "test-car", trackId: "test-track" }).returning({ id: sessions.id }).get();
    sessionIds.push(session.id);
    capture.attachSession(session.id, Promise.resolve(), () => {});
    const frames = fixtureFrames();
    capture.writeRecord(frames[0]!, 100);
    const candidate: DetectorOwnershipWindow = {
      revision: 1, lapNumber: 1, startOffset: META_FRAME_BYTES, startOrdinal: 0,
      frameCount: 0, status: "provisional", trailingContextFrameCount: 0, bounded: true,
      preparationOnly: true,
    };
    capture.processTransitions([ownershipTransition("candidate-start", candidate)], null);
    for (let index = 1; index <= 1_250; index++) capture.writeRecord(frames[1]!, 100 + index);

    const nextOffset = capture.getCurrentByteOffset();
    capture.writeRecord(frames[2]!, 1_351);
    const next: DetectorOwnershipWindow = {
      revision: 2, lapNumber: 2, startOffset: nextOffset, startOrdinal: 1_251,
      frameCount: 1, status: "provisional", trailingContextFrameCount: 0, bounded: true,
    };
    capture.processTransitions([ownershipTransition("window-start", next)], null);
    const lap = await db.insert(laps).values({
      sessionId: session.id, lapNumber: 2, lapTime: 61, isValid: true, rawByteOffset: nextOffset, rawFrameCount: 1,
    }).returning({ id: laps.id }).get();
    capture.bindLap({ sessionId: session.id, lapId: lap.id, lapNumber: 2, startByteOffset: nextOffset, frameCount: 1 });
    capture.processTransitions([ownershipTransition("window-finalized", { ...next, revision: 3, status: "final" })], null);
    await capture.stop();

    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const recorded = [];
    for (const chunk of manifest.chunks) {
      const artifact = await readFile(join(directory, chunk.path));
      recorded.push(...[...iterateSessionCaptureRecords(artifact, chunk.sourceRecordByteOffset, { strict: true })]
        .filter(record => record.kind === "frame").slice(0, chunk.recordCount));
    }
    expect(capture.isSealed).toBe(true);
    expect(manifest.sourceRecordCount).toBe(1_252);
    expect(manifest.chunks.at(-1)).toMatchObject({ kind: "lap", lapId: String(lap.id), ownedFrameCount: 1 });
    expect(recorded.map(record => record.frameTimeMs)).toEqual(Array.from({ length: 1_252 }, (_, index) => 100 + index));
    expect(recorded.at(-1)?.frame).toEqual(frames[2]);
  });

  it("closes a RaceRoom final-incomplete lap before preserving continued AI-control raw frames in auxiliary storage", async () => {
    initServerGameAdapters();
    registerDriverProfileLapNotifier(() => {});
    resetParserState("raceroom");
    const directory = await mkdtemp(join(tmpdir(), "raceiq-direct-raceroom-ai-tail-"));
    directories.push(directory);
    const frames = [
      raceRoomFrame(0.1, 100),
      raceRoomFrame(0.2, 101),
      raceRoomFrame(0.3, 102, 1),
      raceRoomFrame(0.4, 103, 1),
      raceRoomFrame(0.5, 104, 1),
    ] as const;
    let locator: ParserReplayLocator | null = null;
    const unsubscribe = subscribeParserSource(input => { if (input.frame === frames[2]) locator = input.locator; });
    const parsed = frames.slice(0, 3).map((frame, index) => parsePacket(frame, 100 + index));
    unsubscribe();
    expect(parsed[0]).not.toBeNull();
    expect(parsed[1]).not.toBeNull();
    expect(parsed[2]).toBeNull();
    expect(locator).not.toBeNull();

    const session = await db.insert(sessions).values({ gameId: "raceroom", carId: "12829", trackId: "2520", rawFile: null }).returning({ id: sessions.id }).get();
    sessionIds.push(session.id);
    const manifestPath = join(directory, "capture-manifest.json");
    const capture = new DirectCaptureRecording("raceroom", directory, manifestPath, { writerOptions: { maxBatchDelayMs: 0 } });
    captures.push(capture);
    await capture.ready;
    capture.attachSession(session.id, Promise.resolve(), () => {});

    const startOffset = capture.getCurrentByteOffset();
    capture.writeRecord(frames[0], 100);
    const window: DetectorOwnershipWindow = {
      revision: 1, lapNumber: 1, startOffset, startOrdinal: 0,
      frameCount: 1, status: "provisional", trailingContextFrameCount: 0, bounded: true,
    };
    capture.processTransitions([ownershipTransition("window-start", window)], null);
    capture.writeRecord(frames[1], 101);
    capture.writeRecord(frames[2], 102);
    const lap = await db.insert(laps).values({
      sessionId: session.id, lapNumber: 1, lapTime: 61.25, isValid: false,
      invalidReason: "incomplete", rawByteOffset: startOffset, rawFrameCount: 3,
    }).returning({ id: laps.id }).get();
    capture.processTransitions([
      ownershipTransition("final-incomplete", { ...window, revision: 2, frameCount: 3, status: "incomplete" }),
    ], locator);
    capture.bindLap({ sessionId: session.id, lapId: lap.id, lapNumber: 1, startByteOffset: startOffset, frameCount: 3 });
    capture.writeRecord(frames[3], 103);
    capture.writeRecord(frames[4], 104);
    await capture.stop();

    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    expect(manifest.gameId).toBe("raceroom");
    expect(manifest.sourceRecordCount).toBe(5);
    expect(manifest.chunks).toHaveLength(2);
    const [lapChunk, auxiliaryChunk] = manifest.chunks;
    expect(lapChunk).toMatchObject({
      kind: "lap", lapId: String(lap.id), lapNumber: 1,
      recordCount: 3, ownedFrameCount: 3, firstOrdinal: 0, sourceStart: 0, sourceEnd: 3,
    });
    expect(lapChunk.trailingContextFrameCount ?? 0).toBe(0);
    expect(auxiliaryChunk).toMatchObject({ kind: "auxiliary", recordCount: 2, firstOrdinal: 3, sourceStart: 3, sourceEnd: 5 });
    expect(auxiliaryChunk.lapId).toBeUndefined();
    expect(auxiliaryChunk.lapNumber).toBeUndefined();
    expect(auxiliaryChunk.ownedFrameCount).toBeUndefined();
    expect(auxiliaryChunk.parserBootstrapHash).toBeUndefined();
    expect(auxiliaryChunk.trailingContextFrameCount).toBeUndefined();

    const published = await db.select().from(laps).where(eq(laps.id, lap.id)).get();
    expect(published).toMatchObject({
      captureChunkId: lapChunk.id, sourceFrameStart: 0, sourceFrameCount: 3,
      rawByteOffset: startOffset, rawFrameCount: 3, invalidReason: "incomplete",
    });

    await runSessionCaptureMaintenanceNow();
    const replayedFrames: Buffer[] = [];
    const replayedTimes: number[] = [];
    for await (const record of iterateSessionCaptureRecordsFromSource({
      rawFile: manifestPath, source: null, gameId: "raceroom", carId: "12829", trackId: "2520", captureFormatVersion: 1,
    }, { strict: true })) {
      if (record.kind !== "frame") continue;
      replayedFrames.push(record.frame);
      replayedTimes.push(record.frameTimeMs!);
    }
    expect(replayedFrames).toEqual([...frames]);
    expect(replayedTimes).toEqual([100, 101, 102, 103, 104]);

    const replayedLap = await getLapById(lap.id);
    expect(replayedLap?.parseError).toBeUndefined();
    expect(replayedLap?.telemetry).toHaveLength(2);
    expect(replayedLap?.telemetry.map(packet => packet.LapNumber)).toEqual([1, 1]);

    const exported = await buildLapsZip([lap.id]);
    const imported = await importLapsZip(exported.bytes, { ownership: "others" });
    expect(imported.errors).toEqual([]);
    expect(imported.laps).toHaveLength(1);
    const importedLapId = imported.laps[0]!.lapId;
    const importedLapRow = await db.select({ sessionId: laps.sessionId }).from(laps).where(eq(laps.id, importedLapId)).get();
    if (importedLapRow) sessionIds.push(importedLapRow.sessionId);
    const importedReplay = await getLapById(importedLapId);
    expect(importedReplay?.parseError).toBeUndefined();
    expect(importedReplay?.telemetry).toHaveLength(2);
  });

  it("leaves RaceRoom normal completed lap rotation unchanged", async () => {
    initServerGameAdapters();
    registerDriverProfileLapNotifier(() => {});
    resetParserState("raceroom");
    const directory = await mkdtemp(join(tmpdir(), "raceiq-direct-raceroom-complete-"));
    directories.push(directory);
    const frames = [raceRoomFrame(0.1, 200), raceRoomFrame(0.2, 201), raceRoomFrame(0.3, 202)] as const;
    let locator: ParserReplayLocator | null = null;
    const unsubscribe = subscribeParserSource(input => { if (input.frame === frames[1]) locator = input.locator; });
    for (const [index, frame] of frames.entries()) parsePacket(frame, 200 + index);
    unsubscribe();
    expect(locator).not.toBeNull();

    const session = await db.insert(sessions).values({ gameId: "raceroom", carId: "12829", trackId: "2520", rawFile: null }).returning({ id: sessions.id }).get();
    sessionIds.push(session.id);
    const manifestPath = join(directory, "capture-manifest.json");
    const capture = new DirectCaptureRecording("raceroom", directory, manifestPath, { writerOptions: { maxBatchDelayMs: 0 } });
    captures.push(capture);
    await capture.ready;
    capture.attachSession(session.id, Promise.resolve(), () => {});

    const startOffset = capture.getCurrentByteOffset();
    capture.writeRecord(frames[0], 200);
    const window: DetectorOwnershipWindow = {
      revision: 1, lapNumber: 1, startOffset, startOrdinal: 0,
      frameCount: 1, status: "provisional", trailingContextFrameCount: 0, bounded: true,
    };
    capture.processTransitions([ownershipTransition("window-start", window)], null);
    capture.writeRecord(frames[1], 201);
    const lap = await db.insert(laps).values({
      sessionId: session.id, lapNumber: 1, lapTime: 61, isValid: true,
      rawByteOffset: startOffset, rawFrameCount: 2,
    }).returning({ id: laps.id }).get();
    capture.bindLap({ sessionId: session.id, lapId: lap.id, lapNumber: 1, startByteOffset: startOffset, frameCount: 2 });
    capture.processTransitions([
      ownershipTransition("window-finalized", { ...window, revision: 2, frameCount: 2, status: "final" }),
    ], locator);
    capture.writeRecord(frames[2], 202);
    await capture.stop();

    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    expect(manifest.chunks).toHaveLength(2);
    expect(manifest.chunks[0]).toMatchObject({
      kind: "lap", lapId: String(lap.id), recordCount: 2, ownedFrameCount: 2,
    });
    expect(manifest.chunks[1]).toMatchObject({ kind: "auxiliary", recordCount: 1 });
    expect(manifest.chunks[1].parserBootstrapHash).toBeUndefined();
    expect(manifest.chunks[1].trailingContextFrameCount).toBeUndefined();
    const replayed = await getLapById(lap.id);
    expect(replayed?.parseError).toBeUndefined();
    expect(replayed?.telemetry).toHaveLength(2);
  });

  it("defers RaceRoom final-incomplete closure with a missing locator, then preserves continued raw frames in strict context-free auxiliary storage", async () => {
    const frames = [
      raceRoomFrame(0.1, 100),
      raceRoomFrame(0.2, 101),
      raceRoomFrame(0.3, 102, 1),
      raceRoomFrame(0.4, 103, 1),
    ] as const;
    const timestamps = [100, 101, 102, 103];
    const fixture = await createRaceRoomCapture("raceiq-direct-raceroom-missing-locator");
    const { capture, directory, manifestPath, session } = fixture;
    const { startOffset, window } = await startPromotedRaceRoomLap(capture, frames.slice(0, 2), timestamps.slice(0, 2));
    const lap = await db.insert(laps).values({
      sessionId: session.id, lapNumber: 1, lapTime: 61.25, isValid: false,
      invalidReason: "incomplete", rawByteOffset: startOffset, rawFrameCount: 2,
    }).returning({ id: laps.id }).get();
    capture.processTransitions([
      ownershipTransition("final-incomplete", { ...window, revision: 3, frameCount: 2, status: "incomplete" }),
    ], null);
    expect(capture.hasFailed).toBe(false);
    capture.bindLap({ sessionId: session.id, lapId: lap.id, lapNumber: 1, startByteOffset: startOffset, frameCount: 2 });
    capture.writeRecord(frames[2]!, 102);
    capture.writeRecord(frames[3]!, 103);
    await capture.stop();
    expect(capture.hasFailed).toBe(false);

    const manifest = await verifyRaceRoomCapture(directory, manifestPath, frames, timestamps);
    expect(manifest.sourceRecordCount).toBe(4);
    expect(manifest.chunks).toHaveLength(2);
    const [lapChunk, auxiliaryChunk] = manifest.chunks;
    expect(lapChunk).toMatchObject({
      kind: "lap", lapId: String(lap.id), lapNumber: 1,
      recordCount: 2, ownedFrameCount: 2, firstOrdinal: 0, sourceStart: 0, sourceEnd: 2,
    });
    expect(lapChunk.sourceRecordByteOffset).toBe(lapChunk.ownedFrameByteOffset);
    expect(lapChunk.parserBootstrapHash).toBe(createHash("sha256").update(RACEROOM_BOOTSTRAP_PAYLOAD).digest("hex"));
    expect(lapChunk.trailingContextFrameCount ?? 0).toBe(0);
    expect(auxiliaryChunk).toMatchObject({ kind: "auxiliary", recordCount: 2, firstOrdinal: 2, sourceStart: 2, sourceEnd: 4 });
    expect(auxiliaryChunk.lapId).toBeUndefined();
    expect(auxiliaryChunk.lapNumber).toBeUndefined();
    expect(auxiliaryChunk.ownedFrameCount).toBeUndefined();
    await assertContextFreeRaceRoomAuxiliary(directory, auxiliaryChunk, frames.slice(2), timestamps.slice(2));

    const published = await db.select().from(laps).where(eq(laps.id, lap.id)).get();
    expect(published).toMatchObject({
      captureChunkId: lapChunk.id, sourceFrameStart: 0, sourceFrameCount: 2,
      rawByteOffset: startOffset, rawFrameCount: 2, invalidReason: "incomplete",
    });

    await unpublishRaceRoomCapture(session.id, lap.id);
    expect(await db.select({
      captureChunkId: laps.captureChunkId, sourceFrameStart: laps.sourceFrameStart, sourceFrameCount: laps.sourceFrameCount,
    }).from(laps).where(eq(laps.id, lap.id)).get()).toMatchObject({ captureChunkId: lapChunk.id, sourceFrameStart: 0, sourceFrameCount: 2 });

    const replayedFrames: Buffer[] = [];
    const replayedTimes: number[] = [];
    for await (const record of iterateSessionCaptureRecordsFromSource({
      rawFile: manifestPath, source: null, gameId: "raceroom", carId: "12829", trackId: "2520", captureFormatVersion: 1,
    }, { strict: true })) {
      if (record.kind !== "frame") continue;
      replayedFrames.push(record.frame);
      replayedTimes.push(record.frameTimeMs!);
    }
    expect(replayedFrames).toEqual([...frames]);
    expect(replayedTimes).toEqual(timestamps);

    const replayedLap = await getLapById(lap.id);
    expect(replayedLap?.parseError).toBeUndefined();
    expect(replayedLap?.telemetry).toHaveLength(2);
    expect(replayedLap?.telemetry.map(packet => packet.LapNumber)).toEqual([1, 1]);

    const exported = await buildLapsZip([lap.id]);
    const imported = await importLapsZip(exported.bytes, { ownership: "others" });
    expect(imported.errors).toEqual([]);
    expect(imported.laps).toHaveLength(1);
    const importedLapId = imported.laps[0]!.lapId;
    const importedLapRow = await db.select({ sessionId: laps.sessionId }).from(laps).where(eq(laps.id, importedLapId)).get();
    if (importedLapRow) sessionIds.push(importedLapRow.sessionId);
    const importedReplay = await getLapById(importedLapId);
    expect(importedReplay?.parseError).toBeUndefined();
    expect(importedReplay?.telemetry).toHaveLength(2);
  });

  it("shuts down a RaceRoom final-incomplete lap with a missing locator without creating an empty auxiliary chunk", async () => {
    const frames = [raceRoomFrame(0.1, 100), raceRoomFrame(0.2, 101)] as const;
    const timestamps = [100, 101];
    const fixture = await createRaceRoomCapture("raceiq-direct-raceroom-missing-locator-shutdown");
    const { capture, directory, manifestPath, session } = fixture;
    const { startOffset, window } = await startPromotedRaceRoomLap(capture, frames, timestamps);
    const lap = await db.insert(laps).values({
      sessionId: session.id, lapNumber: 1, lapTime: 61, isValid: false,
      invalidReason: "incomplete", rawByteOffset: startOffset, rawFrameCount: 2,
    }).returning({ id: laps.id }).get();
    capture.processTransitions([
      ownershipTransition("final-incomplete", { ...window, revision: 3, frameCount: 2, status: "incomplete" }),
    ], null);
    expect(capture.hasFailed).toBe(false);
    capture.bindLap({ sessionId: session.id, lapId: lap.id, lapNumber: 1, startByteOffset: startOffset, frameCount: 2 });
    await capture.stop();
    expect(capture.hasFailed).toBe(false);

    const manifest = await verifyRaceRoomCapture(directory, manifestPath, frames, timestamps);
    expect(manifest.chunks).toHaveLength(1);
    expect(manifest.chunks[0]).toMatchObject({
      kind: "lap", lapId: String(lap.id), recordCount: 2, ownedFrameCount: 2, firstOrdinal: 0, sourceStart: 0, sourceEnd: 2,
    });
    expect(manifest.chunks.some((chunk: { kind: string }) => chunk.kind === "auxiliary")).toBe(false);
    expect((await readdir(directory)).filter(name => name.endsWith(".bin"))).toContain(manifest.chunks[0].path);
    expect((await getLapById(lap.id))?.parseError).toBeUndefined();
  });

  it("keeps repeated RaceRoom final-incomplete transitions idempotent without duplicate or empty chunks", async () => {
    const frames = [raceRoomFrame(0.1, 100), raceRoomFrame(0.2, 101), raceRoomFrame(0.3, 102, 1)] as const;
    const timestamps = [100, 101, 102];
    const fixture = await createRaceRoomCapture("raceiq-direct-raceroom-repeated-final");
    const { capture, directory, manifestPath, session } = fixture;
    const { startOffset, window } = await startPromotedRaceRoomLap(capture, frames.slice(0, 2), timestamps.slice(0, 2));
    const lap = await db.insert(laps).values({
      sessionId: session.id, lapNumber: 1, lapTime: 61, isValid: false,
      invalidReason: "incomplete", rawByteOffset: startOffset, rawFrameCount: 2,
    }).returning({ id: laps.id }).get();
    const incomplete = ownershipTransition("final-incomplete", { ...window, revision: 3, frameCount: 2, status: "incomplete" });
    capture.processTransitions([incomplete], null);
    capture.processTransitions([incomplete], null);
    capture.processTransitions([incomplete], null);
    expect(capture.hasFailed).toBe(false);
    capture.bindLap({ sessionId: session.id, lapId: lap.id, lapNumber: 1, startByteOffset: startOffset, frameCount: 2 });
    capture.writeRecord(frames[2]!, 102);
    await capture.stop();
    expect(capture.hasFailed).toBe(false);

    const manifest = await verifyRaceRoomCapture(directory, manifestPath, frames, timestamps);
    expect(manifest.sourceRecordCount).toBe(3);
    expect(manifest.chunks).toHaveLength(2);
    const [lapChunk, auxiliaryChunk] = manifest.chunks;
    expect(lapChunk).toMatchObject({ kind: "lap", lapId: String(lap.id), recordCount: 2, ownedFrameCount: 2, sourceEnd: 2 });
    expect(auxiliaryChunk).toMatchObject({ kind: "auxiliary", recordCount: 1, firstOrdinal: 2, sourceStart: 2, sourceEnd: 3 });
    await assertContextFreeRaceRoomAuxiliary(directory, auxiliaryChunk, [frames[2]!], [102]);
    expect((await readdir(directory)).filter(name => name.endsWith(".bin")).length).toBeGreaterThanOrEqual(2);
  });

  it("defers RaceRoom final-incomplete closure when a non-null locator fails to materialize", async () => {
    const frames = [raceRoomFrame(0.1, 100), raceRoomFrame(0.2, 101), raceRoomFrame(0.3, 102, 1)] as const;
    const timestamps = [100, 101, 102];
    const fixture = await createRaceRoomCapture("raceiq-direct-raceroom-unusable-locator");
    const { capture, directory, manifestPath, session } = fixture;
    const unusableLocator: ParserReplayLocator = Object.freeze({ gameId: "raceroom", sequence: 0, byteCost: 0 });
    expect(materializeParserInitializationPlan(unusableLocator)).toBeNull();
    const { startOffset, window } = await startPromotedRaceRoomLap(capture, frames.slice(0, 2), timestamps.slice(0, 2));
    const lap = await db.insert(laps).values({
      sessionId: session.id, lapNumber: 1, lapTime: 61, isValid: false,
      invalidReason: "incomplete", rawByteOffset: startOffset, rawFrameCount: 2,
    }).returning({ id: laps.id }).get();
    capture.processTransitions([
      ownershipTransition("final-incomplete", { ...window, revision: 3, frameCount: 2, status: "incomplete" }),
    ], unusableLocator);
    expect(capture.hasFailed).toBe(false);
    capture.bindLap({ sessionId: session.id, lapId: lap.id, lapNumber: 1, startByteOffset: startOffset, frameCount: 2 });
    capture.writeRecord(frames[2]!, 102);
    await capture.stop();
    expect(capture.hasFailed).toBe(false);

    const manifest = await verifyRaceRoomCapture(directory, manifestPath, frames, timestamps);
    expect(manifest.chunks).toHaveLength(2);
    const [lapChunk, auxiliaryChunk] = manifest.chunks;
    expect(lapChunk).toMatchObject({ kind: "lap", lapId: String(lap.id), recordCount: 2, ownedFrameCount: 2 });
    expect(auxiliaryChunk).toMatchObject({ kind: "auxiliary", recordCount: 1, firstOrdinal: 2, sourceStart: 2, sourceEnd: 3 });
    await assertContextFreeRaceRoomAuxiliary(directory, auxiliaryChunk, [frames[2]!], [102]);
  });

  it("uses a delayed valid RaceRoom locator to initialize the next lap chunk after preserving context-free auxiliary frames", async () => {
    const frames = [
      raceRoomFrame(0.1, 100),
      raceRoomFrame(0.2, 101),
      raceRoomFrame(0.3, 102, 1),
      raceRoomFrame(0.4, 103),
    ] as const;
    const timestamps = [100, 101, 102, 103];
    const fixture = await createRaceRoomCapture("raceiq-direct-raceroom-delayed-locator");
    const { capture, directory, manifestPath, session } = fixture;
    const { startOffset, window } = await startPromotedRaceRoomLap(capture, frames.slice(0, 2), timestamps.slice(0, 2));
    const lap1 = await db.insert(laps).values({
      sessionId: session.id, lapNumber: 1, lapTime: 61, isValid: false,
      invalidReason: "incomplete", rawByteOffset: startOffset, rawFrameCount: 2,
    }).returning({ id: laps.id }).get();
    capture.processTransitions([
      ownershipTransition("final-incomplete", { ...window, revision: 3, frameCount: 2, status: "incomplete" }),
    ], null);
    expect(capture.hasFailed).toBe(false);
    capture.bindLap({ sessionId: session.id, lapId: lap1.id, lapNumber: 1, startByteOffset: startOffset, frameCount: 2 });
    capture.writeRecord(frames[2]!, 102);

    const locator = await freshRaceRoomLocator(frames[3]!, 103);
    const locatorPlan = materializeParserInitializationPlan(locator);
    expect(locatorPlan).not.toBeNull();
    expect(locatorPlan?.precedingRecords).toEqual([]);

    const lap2StartOffset = capture.getCurrentByteOffset();
    capture.writeRecord(frames[3]!, 103);
    await capture.waitForStandby();
    const window2: DetectorOwnershipWindow = {
      revision: 4, lapNumber: 2, startOffset: lap2StartOffset, startOrdinal: 3,
      frameCount: 1, status: "provisional", trailingContextFrameCount: 0, bounded: true,
    };
    capture.processTransitions([ownershipTransition("window-start", window2)], locator);
    const lap2 = await db.insert(laps).values({
      sessionId: session.id, lapNumber: 2, lapTime: 30, isValid: true,
      rawByteOffset: lap2StartOffset, rawFrameCount: 1,
    }).returning({ id: laps.id }).get();
    capture.bindLap({ sessionId: session.id, lapId: lap2.id, lapNumber: 2, startByteOffset: lap2StartOffset, frameCount: 1 });
    await capture.waitForStandby();
    capture.processTransitions([
      ownershipTransition("window-finalized", { ...window2, revision: 5, frameCount: 1, status: "final" }),
    ], locator);
    await capture.stop();
    expect(capture.hasFailed).toBe(false);

    const manifest = await verifyRaceRoomCapture(directory, manifestPath, frames, timestamps);
    expect(manifest.sourceRecordCount).toBe(4);
    expect(manifest.chunks).toHaveLength(3);
    const [lap1Chunk, auxiliaryChunk, lap2Chunk] = manifest.chunks;
    expect(lap1Chunk).toMatchObject({
      kind: "lap", lapId: String(lap1.id), ownedFrameCount: 2, recordCount: 2,
      firstOrdinal: 0, sourceStart: 0, sourceEnd: 2,
    });
    expect(auxiliaryChunk).toMatchObject({ kind: "auxiliary", recordCount: 1, firstOrdinal: 2, sourceStart: 2, sourceEnd: 3 });
    await assertContextFreeRaceRoomAuxiliary(directory, auxiliaryChunk, [frames[2]!], [102]);
    expect(lap2Chunk).toMatchObject({
      kind: "lap", lapId: String(lap2.id), lapNumber: 2, ownedFrameCount: 1, recordCount: 1,
      firstOrdinal: 3, sourceStart: 3, sourceEnd: 4,
    });
    expect(lap2Chunk.parserBootstrapHash).toBe(createHash("sha256").update(RACEROOM_BOOTSTRAP_PAYLOAD).digest("hex"));
    expect(lap2Chunk.sourceRecordByteOffset).toBe(lap2Chunk.ownedFrameByteOffset);

    const lap2Bootstrap = [...iterateSessionCaptureRecords(await readFile(join(directory, lap2Chunk.path)), undefined, { strict: true })]
      .find(record => record.kind === "parser-bootstrap" && record.offset < lap2Chunk.sourceRecordByteOffset!);
    expect(lap2Bootstrap).toBeDefined();
    if (lap2Bootstrap && lap2Bootstrap.kind === "parser-bootstrap") {
      expect(createHash("sha256").update(lap2Bootstrap.payload).digest("hex")).toBe(lap2Chunk.parserBootstrapHash);
    }
    const replayedLap2 = await getLapById(lap2.id);
    expect(replayedLap2?.parseError).toBeUndefined();
    const auxPath = join(directory, auxiliaryChunk.path);
    const originalAux = await readFile(auxPath);
    const auxRecords = [...iterateSessionCaptureRecords(originalAux)].filter(record => record.kind === "frame");
    expect(auxRecords.map(record => record.frameTimeMs)).toEqual([102, 103]);
    const boundary = auxRecords[1]!;
    await writeFile(auxPath, Buffer.concat([
      originalAux.subarray(0, boundary.offset), encodeFrameLength(frames[3]!.length, 104), frames[3]!,
    ]));
    try {
      await expect(verifyRaceRoomCapture(directory, manifestPath, frames, timestamps)).rejects.toThrow("trailing context mismatch");
    } finally {
      await writeFile(auxPath, originalAux);
    }
    expect(replayedLap2?.telemetry).toHaveLength(1);
  });

  it("publishes consecutive completed RaceRoom laps while the next lap remains active", async () => {
    const frames = Array.from({ length: 8 }, (_, index) => raceRoomFrame((index + 1) / 10, 200 + index));
    const ready = new Set<number>();
    const waiters = new Map<number, () => void>();
    const fixture = await createRaceRoomCapture("raceiq-direct-raceroom-live-publication", (event) => {
      if (event.type !== "lap-capture-ready" || typeof event.lapId !== "number") return;
      ready.add(event.lapId);
      waiters.get(event.lapId)?.();
    });
    const { capture, directory, manifestPath, session } = fixture;
    let revision = 0;
    const startLap = async (frame: Buffer, timestampMs: number, lapNumber: number) => {
      const startOffset = capture.getCurrentByteOffset();
      const startOrdinal = (capture.sourceOrdinal ?? -1) + 1;
      const locator = await freshRaceRoomLocator(frame, timestampMs);
      capture.writeRecord(frame, timestampMs);
      const candidate: DetectorOwnershipWindow = {
        revision: ++revision, lapNumber, startOffset, startOrdinal, frameCount: 0,
        status: "provisional", trailingContextFrameCount: 0, bounded: true,
        preparationOnly: true, holdForResolution: true,
      };
      capture.processTransitions([ownershipTransition("candidate-start", candidate)], locator);
      const window: DetectorOwnershipWindow = {
        ...candidate, revision: ++revision, frameCount: 1,
        preparationOnly: undefined, holdForResolution: undefined,
      };
      capture.processTransitions([ownershipTransition("window-start", window)], null);
      await capture.waitForStandby();
      const row = await db.insert(laps).values({ sessionId: session.id, lapNumber, lapTime: 60 + lapNumber,
        rawByteOffset: startOffset, rawFrameCount: 1 }).returning({ id: laps.id }).get();
      if (!row) throw new Error(`Failed creating live-publication lap ${lapNumber}`);
      capture.bindLap({ sessionId: session.id, lapId: row.id, lapNumber, startByteOffset: startOffset, frameCount: 1 });
      return { row, window };
    };
    const finishWithRetainedBoundary = (window: DetectorOwnershipWindow) => {
      capture.processTransitions([ownershipTransition("window-finalized", {
        ...window, revision: ++revision, frameCount: 1, trailingContextFrameCount: 1, status: "final",
      })], null);
    };
    const waitForReady = async (lapId: number) => {
      if (ready.has(lapId)) return;
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`Lap ${lapId} was not published during live capture`)), 5_000);
        waiters.set(lapId, () => { clearTimeout(timeout); resolve(); });
      });
    };

    const lap1 = await startLap(frames[0]!, 200, 1);
    capture.writeRecord(frames[1]!, 201);
    finishWithRetainedBoundary(lap1.window);
    capture.writeRecord(frames[2]!, 202);
    await capture.waitForStandby();
    const lap2 = await startLap(frames[3]!, 203, 2);
    capture.writeRecord(frames[4]!, 204);
    finishWithRetainedBoundary(lap2.window);
    capture.writeRecord(frames[5]!, 205);
    await capture.waitForStandby();
    const lap3 = await startLap(frames[6]!, 206, 3);

    await Promise.all([waitForReady(lap1.row.id), waitForReady(lap2.row.id)]);
    expect(capture.active).toBe(true);
    expect(capture.isLapReady(lap1.row.id)).toBe(true);
    expect(capture.isLapReady(lap2.row.id)).toBe(true);
    const beforeStop = JSON.parse(await readFile(manifestPath, "utf8"));
    expect(beforeStop.chunks.filter((chunk: { kind: string }) => chunk.kind === "lap").map((chunk: { lapId: string }) => chunk.lapId))
      .toEqual([String(lap1.row.id), String(lap2.row.id)]);
    expect(beforeStop.sourceRecordCount).toBeGreaterThanOrEqual(4);
    const publishedOwnership = await db.select({
      captureChunkId: laps.captureChunkId, sourceFrameStart: laps.sourceFrameStart, sourceFrameCount: laps.sourceFrameCount,
    }).from(laps).where(eq(laps.sessionId, session.id)).all();
    expect(publishedOwnership).toHaveLength(3);
    expect(publishedOwnership.slice(0, 2).every((lap) => lap.captureChunkId !== null && lap.sourceFrameCount === 1)).toBe(true);

    capture.writeRecord(frames[7]!, 207);
    finishWithRetainedBoundary(lap3.window);
    await capture.stop();
    await verifyRaceRoomCapture(directory, manifestPath, frames, frames.map((_, index) => 200 + index));
  });

  it.each([false, true])("preserves a zero-record RaceRoom predecessor when successor write fails=%s", async (fail) => {
    const { capture, directory, manifestPath, session } = await createRaceRoomCapture("raceiq-boundary-handoff");
    const frames = [raceRoomFrame(0.1, 100), raceRoomFrame(0.2, 101)];
    const { startOffset, window } = await startPromotedRaceRoomLap(capture, frames.slice(0, 1), [100]);
    const first = await db.insert(laps).values({ sessionId: session.id, lapNumber: 1, lapTime: 60,
      rawByteOffset: startOffset, rawFrameCount: 1 }).returning({ id: laps.id }).get();
    capture.bindLap({ sessionId: session.id, lapId: first.id, lapNumber: 1, startByteOffset: startOffset, frameCount: 1 });
    capture.processTransitions([ownershipTransition("final-incomplete", { ...window, status: "incomplete" })], null);
    const secondOffset = capture.getCurrentByteOffset();
    capture.writeRecord(frames[1]!, 101);
    await capture.waitForStandby();
    const locator = await freshRaceRoomLocator(frames[1]!, 101);
    const fault = fail ? spyOn(PreopenedFileWriter.prototype, "appendOwned").mockImplementationOnce(() => {
      throw new Error("injected successor write failure");
    }) : undefined;
    const second = { ...window, lapNumber: 2, startOffset: secondOffset, startOrdinal: 1 };
    try { capture.processTransitions([ownershipTransition("window-start", second)], locator); }
    finally { fault?.mockRestore(); }
    if (fail) {
      await expect(capture.stop()).rejects.toThrow("injected successor write failure");
      const inventory = JSON.parse(await readFile(join(directory, "capture-failure.json"), "utf8"));
      expect(inventory.parts.some((part: { recordCount: number }) => part.recordCount === 0)).toBe(true);
    } else {
      const row = await db.insert(laps).values({ sessionId: session.id, lapNumber: 2, lapTime: 60,
        rawByteOffset: secondOffset, rawFrameCount: 1 }).returning({ id: laps.id }).get();
      capture.bindLap({ sessionId: session.id, lapId: row.id, lapNumber: 2, startByteOffset: secondOffset, frameCount: 1 });
      capture.processTransitions([ownershipTransition("final-incomplete", { ...second, status: "incomplete" })], null);
      await capture.stop();
      await verifyRaceRoomCapture(directory, manifestPath, frames, [100, 101]);
    }
    const capturesOnDisk = await Promise.all((await readdir(directory)).filter(name => name.endsWith(".bin")).map(async name =>
      [...iterateSessionCaptureRecords(await readFile(join(directory, name)))].filter(record => record.kind === "frame")));
    for (const [index, frame] of frames.entries()) {
      expect(capturesOnDisk.flat().some(record => record.frame.equals(frame) && record.frameTimeMs === 100 + index)).toBe(true);
    }
    expect(capturesOnDisk.filter(records => records.some(record => record.frame.equals(frames[1]!))).length).toBe(fail ? 1 : 2);
  });

  it.each([false, true])("handles missing-locator trailing shutdown with conflicting repeat=%s", async (conflict) => {
    const { capture, directory, manifestPath, session } = await createRaceRoomCapture("raceiq-trailing-shutdown");
    const frames = [raceRoomFrame(0.1, 100), raceRoomFrame(0.2, 101)];
    const { startOffset, window } = await startPromotedRaceRoomLap(capture, frames, [100, 101]);
    const row = await db.insert(laps).values({ sessionId: session.id, lapNumber: 1, lapTime: 60,
      rawByteOffset: startOffset, rawFrameCount: 1 }).returning({ id: laps.id }).get();
    capture.bindLap({ sessionId: session.id, lapId: row.id, lapNumber: 1, startByteOffset: startOffset, frameCount: 1 });
    const final = { ...window, frameCount: 1, trailingContextFrameCount: 1, status: "incomplete" as const };
    capture.processTransitions([ownershipTransition("final-incomplete", final)], null);
    if (conflict) {
      capture.processTransitions([ownershipTransition("final-incomplete", { ...final, frameCount: 2 })], null);
      await expect(capture.stop()).rejects.toThrow("Conflicting RaceRoom finalized ownership");
      const inventory = JSON.parse(await readFile(join(directory, "capture-failure.json"), "utf8"));
      expect(inventory.parts.find((part: { owner?: object }) => part.owner).owner.count).toBe(1);
    } else {
      await capture.stop();
      const manifest = await verifyRaceRoomCapture(directory, manifestPath, frames, [100, 101]);
      expect(manifest.chunks.map((chunk: { recordCount: number }) => chunk.recordCount)).toEqual([1, 1]);
      await unpublishRaceRoomCapture(session.id, row.id);
    }
  });

  it("fails safely when RaceRoom frames were already captured beyond the finalized ownership boundary", async () => {
    const frames = [raceRoomFrame(0.1, 100), raceRoomFrame(0.2, 101), raceRoomFrame(0.3, 102)] as const;
    const fixture = await createRaceRoomCapture("raceiq-direct-raceroom-preexisting-extra-frames");
    const { capture, session } = fixture;
    const startOffset = capture.getCurrentByteOffset();
    capture.writeRecord(frames[0]!, 100);
    const window: DetectorOwnershipWindow = {
      revision: 1, lapNumber: 1, startOffset, startOrdinal: 0,
      frameCount: 1, status: "provisional", trailingContextFrameCount: 0, bounded: true,
    };
    capture.processTransitions([ownershipTransition("window-start", window)], null);
    capture.writeRecord(frames[1]!, 101);
    capture.writeRecord(frames[2]!, 102);

    resetParserState("raceroom");
    let locator: ParserReplayLocator | null = null;
    const unsubscribe = subscribeParserSource(input => { if (input.frame === frames[2]) locator = input.locator; });
    parsePacket(frames[2]!, 102);
    unsubscribe();
    expect(locator).not.toBeNull();

    capture.processTransitions([
      ownershipTransition("final-incomplete", { ...window, revision: 2, lapNumber: 1, frameCount: 2, status: "incomplete" }),
    ], locator);
    expect(session.id).toBeGreaterThan(0);
    expect(capture.hasFailed).toBe(true);
    expect(capture.error?.message).toBe("RaceRoom finalized ownership ends at ordinal 1 but 3 frames were already captured");
    await expect(capture.stop()).rejects.toThrow("finalized ownership");
  });
});
