import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, lstatSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { deleteLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { readLapRange } from "@raceiq/backend-core/db/lap-range-queries";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import * as sliceIndexQueries from "@raceiq/backend-core/db/lap-slice-index-queries";
import { cacheDelete, getCacheStats, setCacheMaxBytes, sliceCacheGet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { runUserCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
import { repairDirectCaptureManifests } from "@raceiq/backend-core/session-capture/direct-capture-repair";
import { getSessionOpponentRemovalStatus, startSessionOpponentRemoval } from "@raceiq/backend-core/session-capture/opponent-removal";
import { runSessionDownsampleNow } from "@raceiq/backend-core/session-capture/session-downsample";
import * as livePipeline from "@raceiq/backend-core/telemetry/live-pipeline";
import * as durableDirectory from "@raceiq/capture-formats/session/durable-directory";
import { locateGzipMembers } from "@raceiq/capture-formats/session/sliced-gzip";
import { db } from "@raceiq/db";
import { laps as lapRows, lapSliceIndexes } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { installWorkerPool } from "@raceiq/worker-pool/client";
import type { WorkerPool } from "@raceiq/worker-pool/pool";
import { initServerGameAdapters } from "../../../src/games/init";
import { buildLapsZip, importLapsZip } from "../../../src/laps/archive";
import { createBackendWorkerPool } from "../../../src/worker-pool/create";
import { forzaLapWithPositions, iracingFramesFromIbt, slowForzaLap } from "../../support/session-capture/generated-frames";
import {
  expectLapParity, expectRange, expectSamePackets, loadWholeLap, packetNumbers, readRange, requireSlices, wholeLapPositions, withoutOpponents, type WholeLap,
} from "../../support/session-capture/lap-parity";
import { recordCapture, recordingFrames, type RecordedCapture, type RecordedLap } from "../../support/session-capture/record-capture";

const SESSIONS = "packages/test-fixtures/artifacts/sessions";
const FORZA = `${SESSIONS}/fm-2023-2026-04-09T21-55-03-186Z/fixture.json`;
const IRACING = `${SESSIONS}/iracing-navarra-mx5-2026-10-19.ibt`;
const LMU_OPPONENTS = "packages/game-lmu/test/fixtures/sessions/lmu-real-opponents-2026-10-22.bin.gz";
/** The complete lap of the Forza recording: its position among the recorded laps and its native number. */
const FORZA_LAP = 2;
const FORZA_LAP_NUMBER = 1;
const MIDDLE = { axis: "distance", start: 0.4, end: 0.45 } as const;

let recording = false;
let pool: WorkerPool;
const captures: RecordedCapture[] = [];

beforeAll(() => {
  initGameAdapters();
  initServerGameAdapters();
  registerDriverProfileLapNotifier(() => {});
  pool = createBackendWorkerPool({ size: 2, isRecording: () => recording });
  installWorkerPool(pool);
});
afterEach(async () => {
  recording = false;
  for (const capture of captures.splice(0)) await capture.dispose();
});
afterAll(async () => {
  installWorkerPool(null);
  await pool.close();
});

interface Subject {
  readonly capture: RecordedCapture;
  readonly lap: RecordedLap;
  readonly original: Buffer;
  readonly before: WholeLap;
}

async function track(capture: Promise<RecordedCapture>): Promise<RecordedCapture> {
  captures.push(await capture);
  return captures.at(-1)!;
}

async function subjectOf(capture: RecordedCapture, lap: RecordedLap): Promise<Subject> {
  return { capture, lap, original: readFileSync(lap.path), before: await loadWholeLap(lap.lapId) };
}

async function recordForza(): Promise<Subject> {
  const capture = await track(recordCapture("fm-2023", recordingFrames("fm-2023", FORZA), { lapLimit: 3 }));
  return subjectOf(capture, capture.laps[FORZA_LAP]!);
}

async function sliceForza(): Promise<Subject> {
  const subject = await recordForza();
  await runUserCompressionNow();
  await requireSlices(subject.lap.lapId);
  return subject;
}

/** Makes the next pass look at a bundle again, as a restart of the app does. */
function revisitBundles({ manifestPaths }: RecordedCapture): void {
  const later = new Date(Date.now() + 5_000);
  for (const path of manifestPaths) utimesSync(path, later, later);
}

async function expectWholeLapReads({ lap: { lapId }, before }: Subject): Promise<void> {
  cacheDelete(lapId);
  await expectRange(lapId, before.telemetry, wholeLapPositions(before, "distance"), MIDDLE, "whole-lap");
  cacheDelete(lapId);
}

function storedState(path: string) {
  const { ino, mtimeMs, size } = statSync(path);
  return { ino, mtimeMs, size };
}

const temporaryFiles = (path: string) => readdirSync(dirname(path)).filter((name) => name.endsWith(".tmp"));

/** Spins at 52% of the lap, goes back to 48% and drives on. */
const spin = (fraction: number) => fraction < 0.52 ? fraction
  : fraction < 0.54 ? 0.52 - (fraction - 0.52) * 2
    : fraction < 0.6 ? 0.48 + (fraction - 0.54) * 2 : fraction;
const lostPosition = (missing: number) => (fraction: number) => fraction > 0.3 && fraction < 0.4 ? missing : fraction;
const jumpingPosition = (fraction: number) => fraction > 0.5 && fraction < 0.6 && Math.floor(fraction * 1000) % 3 === 0 ? fraction + 0.25 : fraction;
const returnToPits = (fraction: number) => fraction < 0.8 ? fraction : 0.05 + (fraction - 0.8) * 0.1;

describe("positions that do not only move forward", () => {
  const distortions = [
    ["E1 E2 spin and drive back", spin, spin], ["E6 no position for a while", lostPosition(Number.NaN), lostPosition(-1)],
    ["E6 jumping position", jumpingPosition, jumpingPosition], ["E1 return to pits", returnToPits, returnToPits],
  ] as const;

  /** Laps after a jump back can be separate laps, so every recorded lap is checked. Returns the longest one. */
  async function sliceAndCheck(capture: RecordedCapture): Promise<Subject> {
    const subjects: Subject[] = [];
    for (const lap of capture.laps) subjects.push(await subjectOf(capture, lap));
    await runUserCompressionNow();
    for (const { lap, before } of subjects) await expectLapParity(lap.lapId, before);
    const longest = subjects.sort((a, b) => b.before.telemetry.length - a.before.telemetry.length)[0]!;
    return longest;
  }

  async function expectSpinIsReadThreeTimes({ lap: { lapId } }: Subject, axis: "distance" | "fraction"): Promise<void> {
    const { source, runs } = await readRange(lapId, { axis, start: 0.4995, end: 0.5005 });
    expect({ source, runs: runs.length }).toEqual({ source: "slices", runs: 3 });
    cacheDelete(lapId);
  }

  for (const [name, moveDistance, moveFraction] of distortions) {
    test(`${name}, distance axis (Forza)`, async () => {
      const frames = await forzaLapWithPositions(recordingFrames("fm-2023", FORZA), FORZA_LAP_NUMBER, moveDistance);
      const subject = await sliceAndCheck(await track(recordCapture("fm-2023", frames)));
      expect(subject.before.telemetry.length).toBeGreaterThan(500);
      if (moveDistance === spin) await expectSpinIsReadThreeTimes(subject, "distance");
    });

    test(`${name}, fraction axis (iRacing)`, async () => {
      const subject = await sliceAndCheck(await track(recordCapture("iracing", iracingFramesFromIbt(IRACING, moveFraction), { lapLimit: 1 })));
      expect(subject.before.telemetry.length).toBeGreaterThan(500);
      if (moveFraction === spin) await expectSpinIsReadThreeTimes(subject, "fraction");
    });
  }

  test("a very slow lap has no more slices than a fast one", async () => {
    const frames = await slowForzaLap(recordingFrames("fm-2023", FORZA), FORZA_LAP_NUMBER, 10);
    const subject = await sliceAndCheck(await track(recordCapture("fm-2023", frames)));
    expect(subject.before.telemetry.length).toBeGreaterThan(30_000);
    const { index } = await requireSlices(subject.lap.lapId);
    expect(index.slices.length).toBeGreaterThanOrEqual(20);
    expect(index.slices.length).toBeLessThanOrEqual(21);
  });
});

describe("an index that no longer describes its lap", () => {
  test("E12 an index from an older parser is ignored and rebuilt without touching the file", async () => {
    const subject = await sliceForza();
    const { capture, lap: { lapId, path }, before } = subject;
    await db.update(lapSliceIndexes).set({ parserVersion: "older" }).where(eq(lapSliceIndexes.lapId, lapId)).run();
    await expectWholeLapReads(subject);
    const stored = storedState(path);
    revisitBundles(capture);
    await runUserCompressionNow();
    expect(storedState(path)).toEqual(stored);
    await expectLapParity(lapId, before);
  });

  test("a damaged index row is ignored", async () => {
    const subject = await sliceForza();
    const { lapId } = subject.lap;
    const { payload } = (await sliceIndexQueries.getLapSliceIndex(lapId))!;
    const damaged = Buffer.from(payload!);
    for (let offset = 8; offset < damaged.length; offset += 40) damaged[offset]! ^= 0xff;
    for (const broken of [damaged, Buffer.alloc(0), Buffer.from(payload!).subarray(0, 20)]) {
      await db.update(lapSliceIndexes).set({ payload: broken }).where(eq(lapSliceIndexes.lapId, lapId)).run();
      await expectWholeLapReads(subject);
    }
  });

  test("E13 a rewritten file makes its index stale until the next pass", async () => {
    const subject = await sliceForza();
    const { capture, lap: { lapId, path }, original, before } = subject;
    writeFileSync(path, gzipSync(original));
    await expectWholeLapReads(subject);
    revisitBundles(capture);
    await runUserCompressionNow();
    expect(gunzipSync(readFileSync(path)).equals(original)).toBe(true);
    await expectLapParity(lapId, before);
  });

  test("E13 downsampling a sliced lap", async () => {
    const subject = await sliceForza();
    const { lap: { lapId }, before } = subject;
    // The offered rates skip a compressed recording as no smaller; a lower one forces the rewrite.
    expect(await runSessionDownsampleNow({ mode: "all", targetHz: (10 as number) as 50 })).toMatchObject({ status: "success", failed: [], convertedFiles: 1 });
    const downsampled = await loadWholeLap(lapId);
    expect(downsampled.telemetry.length).toBeLessThan(before.telemetry.length / 3);
    await expectWholeLapReads({ ...subject, before: downsampled });
    await runUserCompressionNow();
    expectSamePackets((await loadWholeLap(lapId)).telemetry, downsampled.telemetry, 0, "downsampled lap");
  });

  test("E13 repairing a sliced bundle", async () => {
    const { capture, lap: { lapId, path }, original, before } = await sliceForza();
    await db.update(lapRows).set({ captureChunkId: null, sourceFrameStart: null, sourceFrameCount: null }).where(eq(lapRows.sessionId, capture.sessionIds.at(-1)!)).run();
    expect(await repairDirectCaptureManifests()).toMatchObject({ failed: 0 });
    expectSamePackets((await loadWholeLap(lapId)).telemetry, before.telemetry, 0, "repaired lap");
    revisitBundles(capture);
    await runUserCompressionNow();
    expect(gunzipSync(readFileSync(path)).equals(original)).toBe(true);
    await expectLapParity(lapId, before);
  });

  test("E13 removing opponents from a sliced LMU session", async () => {
    const capture = await track(recordCapture("lmu", recordingFrames("lmu", LMU_OPPONENTS), { lapLimit: 3, recordLmuOpponents: true }));
    const subject = await subjectOf(capture, capture.laps[1]!);
    const packets = withoutOpponents(subject.before.telemetry);
    await runUserCompressionNow();
    await expectLapParity(subject.lap.lapId, subject.before, packets);
    await startSessionOpponentRemoval({ sessionIds: [...capture.sessionIds] });
    while (getSessionOpponentRemovalStatus().status === "running") await Bun.sleep(5);
    expect(getSessionOpponentRemovalStatus()).toMatchObject({ status: "success", failed: [], removedSessionIds: capture.sessionIds });
    const removed = await loadWholeLap(subject.lap.lapId);
    expect(removed.telemetry.every(({ lmuContext }) => !lmuContext?.competitors)).toBe(true);
    expectSamePackets(withoutOpponents(removed.telemetry), packets, 0, "lap without opponents");
    revisitBundles(capture);
    await runUserCompressionNow();
    await expectLapParity(subject.lap.lapId, subject.before, packets);
  });

  test("a sliced lap exports and imports with the values of a plain one", async () => {
    const { lap: { lapId } } = await recordForza();
    const plainZip = await buildLapsZip([lapId]);
    await runUserCompressionNow();
    await requireSlices(lapId);
    const slicedZip = await buildLapsZip([lapId]);
    const imported: WholeLap[] = [];
    for (const { bytes } of [plainZip, slicedZip]) {
      const result = await importLapsZip(bytes);
      expect(result).toMatchObject({ imported: 1, errors: [] });
      imported.push(await loadWholeLap(result.laps[0]!.lapId));
    }
    expect(imported[1]!.telemetry.length).toBe(imported[0]!.telemetry.length);
    expect(imported[1]!.telemetry.length).toBeGreaterThan(3_000);
    expectSamePackets(imported[1]!.telemetry, imported[0]!.telemetry, 0, "imported lap");
  });
});

describe("damage and interruptions", () => {
  test("E14 one damaged slice reports the whole-lap error and leaves the other slices readable", async () => {
    const { lap: { lapId, path }, before } = await sliceForza();
    const { index, identity } = await damageSlice(lapId, path, 10);
    const positions = wholeLapPositions(before, "distance");
    const damaged = index.slices[10]!;
    const inside = positions[damaged.firstPacketIndex + Math.floor(damaged.packetCount / 2)]!;
    await db.update(lapSliceIndexes).set({ fileIdentity: identity }).where(eq(lapSliceIndexes.lapId, lapId)).run();

    await expectRange(lapId, before.telemetry, positions, { axis: "distance", start: 0.1, end: 0.12 });
    const whole = (await getLapById(lapId))!;
    expect(whole).toMatchObject({ telemetry: [], parseError: expect.any(String) });
    const range = await readRange(lapId, { axis: "distance", start: inside, end: inside + 0.001 });
    expect(range).toMatchObject({ source: "whole-lap", packets: [], runs: [], firstPacketIndex: null });
    expect((range.lap as { parseError?: string }).parseError).toBe(whole.parseError);
  });

  test("E15 stopping before the swap leaves the original and a temporary file the next pass removes", async () => {
    const { capture, lap: { lapId, path }, original, before } = await recordForza();
    const leftover = `${path}.${crypto.randomUUID()}.gz.tmp`;
    writeFileSync(leftover, gzipSync(original).subarray(0, 1_000));
    expectSamePackets((await loadWholeLap(lapId)).telemetry, before.telemetry, 0, "unsliced lap");
    revisitBundles(capture);
    await runUserCompressionNow();
    expect(existsSync(leftover)).toBe(false);
    await expectLapParity(lapId, before);
  });

  test.each(["syncDirectory", "saveLapSliceIndex"] as const)("E15 stopping at %s leaves a valid file that is indexed later", async (step) => {
    const subject = await recordForza();
    const { capture, lap: { lapId, path }, original, before } = subject;
    let stops = 0;
    const stop = step === "syncDirectory"
      ? spyOn(durableDirectory, "syncDirectory").mockImplementation(async () => { throw new Error("power lost"); })
      : spyOn(sliceIndexQueries, "saveLapSliceIndex").mockImplementation(async () => { throw new Error("power lost"); });
    try {
      await runUserCompressionNow();
    } catch (error) {
      expect(String(error)).toContain("power lost");
    } finally {
      stops = stop.mock.calls.length;
      stop.mockRestore();
    }
    expect(stops).toBeGreaterThan(0);
    expect(locateGzipMembers(readFileSync(path))!.length).toBeGreaterThan(1);
    expect(gunzipSync(readFileSync(path)).equals(original)).toBe(true);
    await expectWholeLapReads(subject);
    const stored = storedState(path);
    revisitBundles(capture);
    await runUserCompressionNow();
    expect(storedState(path)).toEqual(stored);
    await expectLapParity(lapId, before);
  });

  test("E16 a session that starts while a lap is sliced leaves the original", async () => {
    const { capture, lap: { lapId, path }, original, before } = await recordForza();
    const firstPath = capture.laps[0]!.path;
    let started = false;
    const active = spyOn(livePipeline, "isSessionActive").mockImplementation(() => started ||= temporaryFiles(firstPath).length > 0);
    try {
      await runUserCompressionNow();
      expect(started).toBe(true);
    } finally {
      active.mockRestore();
    }
    expect(readFileSync(path).equals(original)).toBe(true);
    expect(temporaryFiles(path)).toEqual([]);

    recording = true;
    await runUserCompressionNow();
    expect(readFileSync(path).equals(original) || gunzipSync(readFileSync(path)).equals(original)).toBe(true);
    expect(await sliceIndexQueries.getLapSliceIndex(lapId)).toBeUndefined();
    recording = false;
    revisitBundles(capture);
    await runUserCompressionNow();
    await expectLapParity(lapId, before);
  });

  test("E17 a lap deleted while it is sliced leaves no index", async () => {
    const { capture, lap: { lapId } } = await recordForza();
    const { replaceFile } = durableDirectory;
    let deletion: Promise<boolean> | undefined;
    const replace = spyOn(durableDirectory, "replaceFile").mockImplementation(async (temporary, path) => {
      deletion ??= deleteLap(lapId);
      await replaceFile(temporary, path);
    });
    try {
      await runUserCompressionNow();
    } finally {
      replace.mockRestore();
    }
    expect(await deletion).toBe(true);
    revisitBundles(capture);
    await runUserCompressionNow();
    expect(await sliceIndexQueries.getLapSliceIndex(lapId)).toBeUndefined();
    expect(await readLapRange(lapId, MIDDLE)).toBeNull();
    for (const other of capture.laps.filter((item) => item.lapId !== lapId)) await requireSlices(other.lapId);
  });

  test("E17 E22 a lap deleted while it is read is not found afterwards and leaves nothing in memory", async () => {
    const { lap: { lapId }, before } = await sliceForza();
    const source = await requireSlices(lapId);
    const numbers = packetNumbers(await readRange(lapId, MIDDLE));
    cacheDelete(lapId);
    const [during, deleted] = await Promise.all([readLapRange(lapId, MIDDLE), deleteLap(lapId)]);
    expect(deleted).toBe(true);
    if (during && during.packets.length > 0) {
      expect(packetNumbers(during)).toEqual(numbers);
      expectSamePackets(during.packets, before.telemetry, numbers[0]!, "lap read while deleted");
    }
    expect(await readLapRange(lapId, MIDDLE)).toBeNull();
    expect(source.index.slices.some((_, slice) => sliceCacheGet(lapId, slice, source.publicationIdentity))).toBe(false);
  });

  test("E18 a full disk keeps the original and removes the temporary file", async () => {
    const { capture, lap: { lapId, path }, original, before } = await recordForza();
    const replace = spyOn(durableDirectory, "replaceFile").mockImplementation(async () => { throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" }); });
    try {
      await runUserCompressionNow();
      expect(replace).toHaveBeenCalled();
    } finally {
      replace.mockRestore();
    }
    expect(readFileSync(path).equals(original)).toBe(true);
    expect(temporaryFiles(path)).toEqual([]);
    expect(await sliceIndexQueries.getLapSliceIndex(lapId)).toBeUndefined();
    revisitBundles(capture);
    await runUserCompressionNow();
    await expectLapParity(lapId, before);
  });

  test("AC8 a lap compressed as one gzip stream opens, is sliced and opens again", async () => {
    const subject = await recordForza();
    const { capture, lap: { lapId, path }, original, before } = subject;
    writeFileSync(path, gzipSync(original));
    await expectWholeLapReads(subject);
    revisitBundles(capture);
    await runUserCompressionNow();
    const stored = readFileSync(path);
    expect(locateGzipMembers(stored)!.length).toBeGreaterThan(1);
    expect(gunzipSync(stored).equals(original)).toBe(true);
    expectSamePackets((await loadWholeLap(lapId)).telemetry, before.telemetry, 0, "sliced lap");
    await expectLapParity(lapId, before);
  });
});

describe("slices kept in memory", () => {
  test("E23 changing a returned packet does not change the next read", async () => {
    const { lap: { lapId }, before } = await sliceForza();
    cacheDelete(lapId);
    const positions = wholeLapPositions(before, "distance");
    const first = await expectRange(lapId, before.telemetry, positions, MIDDLE);
    for (const packet of first.packets as (TelemetryPacket & Record<string, unknown>)[]) {
      for (const key of Object.keys(packet)) packet[key as "Speed"] = -1;
    }
    await expectRange(lapId, before.telemetry, positions, MIDDLE);
  });

  test("E22 reading more laps than fit in memory stays under the limit", async () => {
    const { capture } = await sliceForza();
    const limit = 2 * 1024 * 1024;
    const { maxBytes } = getCacheStats();
    setCacheMaxBytes(limit);
    try {
      for (const { lapId } of capture.laps) {
        await readRange(lapId, { axis: "time", start: 0, end: 1_000 });
        expect(getCacheStats().bytesUsed).toBeLessThanOrEqual(limit);
      }
    } finally {
      setCacheMaxBytes(maxBytes);
    }
  });
});

/** Overwrites part of one stored slice without changing the length of the file. */
async function damageSlice(lapId: number, path: string, slice: number) {
  const { index } = await requireSlices(lapId);
  const { offset, length } = index.slices[slice]!;
  const stored = readFileSync(path);
  stored.fill(0, offset + Math.floor(length / 2), offset + Math.floor(length / 2) + 32);
  writeFileSync(path, stored);
  cacheDelete(lapId);
  const { dev, ino, size, mtimeMs } = lstatSync(path);
  return { index, identity: `${dev}:${ino}:${size}:${mtimeMs}` };
}
