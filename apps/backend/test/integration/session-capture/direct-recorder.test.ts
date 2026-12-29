import { afterEach, describe, expect, it } from "bun:test";
import { Effect } from "effect";
import { verifyManifest } from "@raceiq/capture-splitting";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
import { parsePacket, resetParserState, subscribeParserSource, type ParserReplayLocator } from "@raceiq/backend-core/games/packet-dispatch";
import type { DetectorOwnershipTransition, DetectorOwnershipWindow } from "@raceiq/telemetry-core/processor/ordinal-engine";
import { DirectCaptureRecording } from "@raceiq/backend-core/session-capture/direct-recorder";
import { iterateSessionCaptureRecordsFromSource } from "@raceiq/backend-core/session-capture/source-loader";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { updateSessionRawFile } from "@raceiq/backend-core/db/session-queries";
import { initServerGameAdapters } from "../../../src/games/init";
import { eq } from "drizzle-orm";
import { runSessionCaptureMaintenanceNow } from "@raceiq/backend-core/session-capture/compressor";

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

  it("publishes delayed binding after close and reconstructs shared lap boundary once", async () => {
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

    const session = await db.insert(sessions).values({ gameId: "fm-2023", carId: "test-car", trackId: "test-track", rawFile: null }).returning({ id: sessions.id }).get();
    if (!session) throw new Error("Failed creating direct-recorder session fixture");
    sessionIds.push(session.id);
    const offsetA = META_FRAME_BYTES;
    const offsetB = offsetA + encodeFrameLength(lapAFrame!.length, 100).length + lapAFrame!.length;
    const rowA = await db.insert(laps).values({ sessionId: session.id, lapNumber: 1, lapTime: 60, isValid: true, rawByteOffset: offsetA, rawFrameCount: 1 }).returning({ id: laps.id }).get();
    const rowB = await db.insert(laps).values({ sessionId: session.id, lapNumber: 2, lapTime: 61, isValid: true, rawByteOffset: offsetB, rawFrameCount: 1 }).returning({ id: laps.id }).get();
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
});
