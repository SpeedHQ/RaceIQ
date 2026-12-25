import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, gt } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps } from "@raceiq/db/schema";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import { runSessionCaptureMaintenanceNow } from "@raceiq/backend-core/session-capture/compressor";
import { flushSessionRecorder, isRecordingSession, isSessionActive } from "@raceiq/backend-core/telemetry/live-pipeline";
import { registerLiveIRacingIdentity } from "@raceiq/game-iracing/identity";
import { IRacingTelemetrySource } from "@raceiq/game-iracing/source";
import { iracingAdapter } from "@raceiq/game-iracing-metadata/index";
import { getActiveStrategySessionId } from "@raceiq/race-strategy-core/server";
import type { LiveWorkerHost } from "../../src/live-worker/host";
import { IRacingCaptureManager, iracingCaptureManager } from "../../src/runtime/iracing-capture";
import { blockThisThread, latestSessionId, startLiveWorkerHarness } from "./fixtures/live-worker-harness";
import { IRacingReplayReader, type IRacingReplayPlan } from "./fixtures/live-worker-iracing-replay";

/** Starts just before a lap line, so laps 416 and 417 are both complete. */
const TWO_LAPS: IRacingReplayPlan = { stride: 2, from: 4_100, to: 6_357 };
const FULL_RATE: IRacingReplayPlan = { ...TWO_LAPS, stride: 1 };

let harness: Awaited<ReturnType<typeof startLiveWorkerHarness>>;
beforeAll(async () => { harness = await startLiveWorkerHarness("iracing"); });
afterEach(() => harness.stopHosts());
afterAll(() => harness.close());

type Recorded = Awaited<ReturnType<typeof harness.recordedSince>>;

function replaySource(plan: IRacingReplayPlan): LiveWorkerHost {
  const host = harness.createHost("./live-worker-iracing-entry.ts", plan);
  host.setGames(["iracing"]);
  return host;
}

/** Records on this thread through the source used when the worker is switched off. */
async function recordOnMain(plan: IRacingReplayPlan, atReplayEnd = () => {}): Promise<Recorded> {
  const since = await latestSessionId();
  const reader = new IRacingReplayReader(plan);
  const source = new IRacingTelemetrySource({
    reader,
    ports: backendGameHostPorts,
    registerIdentity: (session) => registerLiveIRacingIdentity(backendGameHostPorts.identities, session),
    onSnapshot: (snapshot, frameTimeMs) => iracingCaptureManager.observe(snapshot, frameTimeMs),
  });
  source.start();
  await reader.exhausted;
  atReplayEnd();
  await source.stop();
  await flushSessionRecorder();
  return harness.recordedSince(since);
}

async function recordOnWorker(plan: IRacingReplayPlan, atReplayEnd = () => {}): Promise<Recorded> {
  const since = await latestSessionId();
  const source = replaySource(plan);
  const ended = harness.replayEnds();
  source.launch();
  await ended;
  atReplayEnd();
  await source.shutDown();
  return harness.recordedSince(since);
}

let twoLapsOnMain: Promise<Recorded> | undefined;
function expectedTwoLaps(): Promise<Recorded> {
  return twoLapsOnMain ??= recordOnMain(TWO_LAPS);
}

function comparable(recorded: Recorded) {
  return recorded.map(({ identity, laps, packets }) => ({ identity, laps, packets }));
}

function finishedLaps(recorded: Recorded[number]) {
  return recorded.laps.filter(({ lapTime, isValid }) => lapTime > 0 && isValid);
}

test("the worker saves the same iRacing laps and recording as the main-thread path", async () => {
  const expected = await expectedTwoLaps();
  const actual = await recordOnWorker(TWO_LAPS);
  expect(expected).toHaveLength(1);
  expect(expected[0]!.identity).toMatchObject({ carId: "206", trackId: "192" });
  expect(finishedLaps(expected[0]!).map(({ lapNumber }) => lapNumber)).toEqual([416, 417]);
  expect(comparable(actual)).toEqual(comparable(expected));
}, 60_000);

test("iRacing frames keep arriving while the main thread is blocked", async () => {
  const dashboard = await harness.connectClient();
  const source = replaySource(FULL_RATE);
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
}, 60_000);

test("a crashed worker restarts, iRacing telemetry returns and the finished lap is kept", async () => {
  const [expected] = await expectedTwoLaps();
  harness.errors.length = 0;
  const dashboard = await harness.connectClient();
  const since = await latestSessionId();
  const source = replaySource(TWO_LAPS);
  source.launch();
  try {
    await harness.until(async () => (await db.select({ id: laps.id }).from(laps).where(and(gt(laps.sessionId, since), gt(laps.lapTime, 0))).all()).length > 0);
    await Bun.sleep(1_500);
    await dashboard.takeFrames();
    const crashedAt = Date.now();
    harness.crashWorker();
    await harness.until(async () => (await dashboard.takeFrames()).some(({ live, at }) => live && at > crashedAt + 500));
    await harness.until(async () => (await latestSessionId()) >= since + 2);
    expect(harness.errors.join("\n")).toContain("Worker exited unexpectedly");
  } finally {
    await source.shutDown();
    await dashboard.close();
  }
  await runSessionCaptureMaintenanceNow();
  const recorded = await harness.recordedSince(since);
  expect(recorded).toHaveLength(2);
  const [crashed, resumed] = recorded;
  const [finishedLap] = finishedLaps(expected!);
  expect(finishedLaps(crashed!)[0]).toEqual(finishedLap);
  const finishedLapEnd = expected!.packets.findLastIndex(([lapNumber]) => lapNumber === finishedLap!.lapNumber) + 1;
  expect(crashed!.packets.length).toBeGreaterThanOrEqual(finishedLapEnd);
  expect(crashed!.packets).toEqual(expected!.packets.slice(0, crashed!.packets.length));
  expect(resumed!.packets.length).toBeGreaterThan(0);
  expect(resumed!.identity).toEqual(expected!.identity);
}, 60_000);

test("quitting iRacing closes the session and keeps every frame recorded so far", async () => {
  const [expected] = await expectedTwoLaps();
  const since = await latestSessionId();
  const source = replaySource(TWO_LAPS);
  source.launch();
  try {
    await harness.until(() => {
      const session = getActiveStrategySessionId();
      return session !== null && isSessionActive() && isRecordingSession(session);
    });
    const sessionId = getActiveStrategySessionId()!;
    expect(sessionId).toBeGreaterThan(since);
    await Bun.sleep(2_000);
    source.setGames([]);
    await harness.until(() => !isSessionActive());
    expect(isRecordingSession(sessionId)).toBe(false);
    await Bun.sleep(1_000);
    expect(isSessionActive()).toBe(false);
    expect(await latestSessionId()).toBe(sessionId);
  } finally {
    await source.shutDown();
  }
  const recorded = await harness.recordedSince(since);
  expect(recorded).toHaveLength(1);
  expect(recorded[0]!.identity).toEqual(expected!.identity);
  expect(recorded[0]!.packets.length).toBeGreaterThan(100);
  expect(recorded[0]!.packets).toEqual(expected!.packets.slice(0, recorded[0]!.packets.length));
}, 60_000);

/** Follows IBT capture through a replay, with iRacing's own files and commands replaced. */
async function captureDuring(record: (plan: IRacingReplayPlan, atReplayEnd: () => void) => Promise<Recorded>) {
  const root = await mkdtemp(join(tmpdir(), "raceiq-worker-ibt-"));
  const sourceDirectory = join(root, "telemetry");
  await mkdir(sourceDirectory);
  const commands: boolean[] = [];
  const manager = new IRacingCaptureManager({
    availability: () => null,
    resolveDirectory: () => sourceDirectory,
    archiveDirectory: join(root, "archive"),
    setLogging: (enabled) => { commands.push(enabled); },
    pollIntervalMs: 0,
    shutdownFlushMs: 0,
  });
  const changes: { enabled: unknown; active: unknown; state: string }[] = [];
  const observe = spyOn(iracingCaptureManager, "observe").mockImplementation((snapshot, frameTimeMs) => {
    manager.observe(snapshot, frameTimeMs);
    const { IsDiskLoggingEnabled: enabled, IsDiskLoggingActive: active } = snapshot.values;
    const previous = changes.at(-1);
    if (previous && previous.enabled === enabled && previous.active === active) return;
    changes.push({ enabled, active, state: manager.status().state });
    void manager.tick();
  });
  try {
    const beforeReplay = (await manager.connect(true)).state;
    let atReplayEnd = "";
    await record({ ...FULL_RATE, to: 5_000, logging: { enabledAt: 100, activeAt: 200 } }, () => { atReplayEnd = manager.status().state; });
    return { beforeReplay, changes, atReplayEnd, commands: [...commands] };
  } finally {
    observe.mockRestore();
    await manager.stop();
    await rm(root, { recursive: true, force: true });
  }
}

test("IBT capture follows iRacing's disk logging from off to on as on the main-thread path", async () => {
  const expected = await captureDuring(recordOnMain);
  const actual = await captureDuring(recordOnWorker);
  expect(expected).toEqual({
    beforeReplay: "waiting-for-iracing",
    changes: [
      { enabled: false, active: false, state: "waiting-for-recording" },
      { enabled: true, active: false, state: "waiting-for-recording" },
      { enabled: true, active: true, state: "recording" },
    ],
    atReplayEnd: "recording",
    commands: [true],
  });
  expect(actual).toEqual(expected);
}, 60_000);

test("cars and tracks named in the worker resolve on main and stay with their own session", async () => {
  const sessions = [
    { sessionId: 501, carId: 990_001, carName: "Worker Test GT3", trackId: 980_001, trackName: "Worker Test Raceway" },
    { sessionId: 502, carId: 990_002, carName: "Worker Test LMP2", trackId: 980_002, trackName: "Worker Test Speedway" },
  ];
  const plan: IRacingReplayPlan = { ...FULL_RATE, to: 4_400, sessions };
  const names = () => sessions.map(({ carId, trackId }) => {
    return { carName: iracingAdapter.getCarName(String(carId)), trackName: iracingAdapter.getTrackName(String(trackId)) };
  });
  const expectedNames = sessions.map(({ carName, trackName }) => ({ carName, trackName }));
  expect(names()).toEqual(sessions.map(({ carId, trackId }) => ({ carName: `iRacing car #${carId}`, trackName: `iRacing track #${trackId}` })));

  const actual = await recordOnWorker(plan);
  await harness.until(() => Bun.deepEquals(names(), expectedNames));
  expect(actual.map(({ identity }) => ({ carId: identity.carId, trackId: identity.trackId })))
    .toEqual(sessions.map(({ carId, trackId }) => ({ carId: String(carId), trackId: String(trackId) })));

  const expected = await recordOnMain(plan);
  expect(expected.every(({ packets }) => packets.length > 0)).toBe(true);
  expect(comparable(actual)).toEqual(comparable(expected));
}, 60_000);
