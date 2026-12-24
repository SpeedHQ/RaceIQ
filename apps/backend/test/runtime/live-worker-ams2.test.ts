import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { eq, gt } from "drizzle-orm";
import { db } from "@raceiq/db";
import { listDiscoveredCars } from "@raceiq/db/discovered-cars";
import { listDiscoveredTracks } from "@raceiq/db/discovered-tracks";
import { discoveredCars, discoveredTracks, laps } from "@raceiq/db/schema";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import { runSessionCaptureMaintenanceNow } from "@raceiq/backend-core/session-capture/compressor";
import { flushSessionRecorder, isRecordingSession, isSessionActive } from "@raceiq/backend-core/telemetry/live-pipeline";
import { AMS2TelemetrySource } from "@raceiq/game-ams2/source";
import type { LiveWorkerHost } from "../../src/live-worker/host";
import { createReplayedAms2MemoryReader } from "./fixtures/live-worker-ams2-replay";
import { blockThisThread, latestSessionId, startLiveWorkerHarness } from "./fixtures/live-worker-harness";

const CAR = { carId: "325487790", name: "Volkswagen Polo" };
const TRACK = { trackId: "165370945", name: "BrandsHatch - BrandsHatch_Indy" };

type Harness = Awaited<ReturnType<typeof startLiveWorkerHarness>>;
type RecordedSession = Awaited<ReturnType<Harness["recordedSince"]>>[number];

let harness: Harness;
beforeAll(async () => { harness = await startLiveWorkerHarness("ams2"); });
afterEach(() => harness.stopHosts());
afterAll(() => harness.close());

function replaySource(): LiveWorkerHost {
  const host = harness.createHost("./live-worker-ams2-entry.ts", null);
  host.setGames(["ams2"]);
  return host;
}

const comparable = ({ identity, laps, packets }: RecordedSession) => ({ identity, laps, packets });

/** Records on this thread through the source used when the worker is switched off. */
async function recordOnMain(): Promise<RecordedSession[]> {
  const since = await latestSessionId();
  const reader = createReplayedAms2MemoryReader();
  const source = new AMS2TelemetrySource({ reader, ports: backendGameHostPorts });
  source.start();
  await reader.exhausted;
  await source.stop();
  await backendGameHostPorts.ingest.finalizeActiveSession("ams2");
  await flushSessionRecorder();
  return harness.recordedSince(since);
}

let mainRecording: Promise<RecordedSession[]> | undefined;
const recordedOnMain = (): Promise<RecordedSession[]> => mainRecording ??= recordOnMain();

/** A recording that ended early holds the first frames of the whole one, in order and without gaps. */
async function expectUnbrokenRecording({ identity, packets }: RecordedSession, minimumPackets: number): Promise<void> {
  const [whole] = await recordedOnMain();
  expect(identity).toEqual(whole!.identity);
  expect(packets.length).toBeGreaterThan(minimumPackets);
  expect(packets).toEqual(whole!.packets.slice(0, packets.length));
}

/** Resolves with the id of the session the worker is recording, once it is newer than `since`. */
async function recordingStarts(since: number): Promise<number> {
  let sessionId = since;
  await harness.until(async () => {
    sessionId = await latestSessionId();
    return sessionId > since && isSessionActive() && isRecordingSession(sessionId);
  });
  return sessionId;
}

test("the worker saves the same AMS2 laps and recording as the main-thread path", async () => {
  const expected = await recordedOnMain();
  const since = await latestSessionId();
  const source = replaySource();
  const ended = harness.replayEnds();
  source.launch();
  await ended;
  await source.shutDown();
  const actual = await harness.recordedSince(since);
  expect(expected).toHaveLength(1);
  expect(expected[0]!.identity).toMatchObject({ carId: CAR.carId, trackId: TRACK.trackId, sessionType: "race" });
  expect(expected[0]!.laps.slice(0, 2).map(({ lapNumber, isValid }) => ({ lapNumber, isValid }))).toEqual([
    { lapNumber: 1, isValid: true }, { lapNumber: 2, isValid: true },
  ]);
  expect(actual.map(comparable)).toEqual(expected.map(comparable));
}, 120_000);

test("AMS2 frames keep arriving while the main thread is blocked", async () => {
  const since = await latestSessionId();
  const dashboard = await harness.connectClient();
  const source = replaySource();
  source.launch();
  try {
    await harness.until(async () => (await dashboard.takeFrames()).some(({ live }) => live));
    await Bun.sleep(1_000);
    await dashboard.takeFrames();
    const blockedAt = Date.now();
    blockThisThread(500);
    const unblockedAt = Date.now();
    const arrivals = (await dashboard.takeFrames()).map(({ at }) => at).filter((at) => at > blockedAt && at <= unblockedAt);
    const gaps = [blockedAt, ...arrivals, unblockedAt];
    expect(Math.max(...gaps.slice(1).map((at, index) => at - gaps[index]!))).toBeLessThanOrEqual(100);
  } finally {
    await source.shutDown();
    await dashboard.close();
  }
  const [recorded] = await harness.recordedSince(since);
  await expectUnbrokenRecording(recorded!, 50);
}, 120_000);

test("closing AMS2 ends its session, with the car and track the worker named in the database", async () => {
  await recordedOnMain();
  await db.delete(discoveredCars).where(eq(discoveredCars.gameId, "ams2"));
  await db.delete(discoveredTracks).where(eq(discoveredTracks.gameId, "ams2"));
  const since = await latestSessionId();
  const source = replaySource();
  source.launch();
  try {
    const sessionId = await recordingStarts(since);
    expect((await listDiscoveredCars("ams2")).map(({ carId, name }) => ({ carId, name }))).toEqual([CAR]);
    expect((await listDiscoveredTracks("ams2")).map(({ trackId, name }) => ({ trackId, name }))).toEqual([TRACK]);
    await Bun.sleep(1_500);

    source.setGames([]);
    await harness.until(() => !isSessionActive() && !isRecordingSession(sessionId));
  } finally {
    await source.shutDown();
  }
  const recorded = await harness.recordedSince(since);
  expect(recorded).toHaveLength(1);
  await expectUnbrokenRecording(recorded[0]!, 50);
}, 120_000);

test("a crashed worker restarts, AMS2 telemetry returns and the finished lap is kept", async () => {
  const [whole] = await recordedOnMain();
  harness.errors.length = 0;
  const since = await latestSessionId();
  const dashboard = await harness.connectClient();
  const source = replaySource();
  source.launch();
  try {
    const crashedSession = await recordingStarts(since);
    await harness.until(async () => (await db.select({ id: laps.id }).from(laps).where(gt(laps.sessionId, since)).all()).length > 0);
    await Bun.sleep(500);
    await dashboard.takeFrames();
    const crashedAt = Date.now();
    harness.crashWorker();
    await recordingStarts(crashedSession);
    await harness.until(async () => (await dashboard.takeFrames()).some(({ live, at }) => live && at > crashedAt + 500));
    expect(harness.errors.join("\n")).toContain("Worker exited unexpectedly");
  } finally {
    await source.shutDown();
    await dashboard.close();
  }
  await runSessionCaptureMaintenanceNow();
  const [crashed] = await harness.recordedSince(since);
  expect(crashed!.laps[0]).toEqual(whole!.laps[0]!);
  await expectUnbrokenRecording(crashed!, whole!.laps[0]!.rawFrameCount! - 1);
}, 120_000);
