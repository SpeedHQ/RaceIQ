import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { MessageChannel } from "node:worker_threads";
import { eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { sessions } from "@raceiq/db/schema";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import type { MarkerLapJob } from "@raceiq/backend-core/live-strategy/input-marker-tracker";
import type { MarkerReferenceLap } from "@raceiq/backend-core/live-strategy/input-markers";
import { runSessionCaptureMaintenanceNow } from "@raceiq/backend-core/session-capture/compressor";
import { canonicalLmuOpponentSourcePath, setLmuOpponentIndexTestPortForTest } from "@raceiq/backend-core/session-capture/lmu-opponent-index-runtime";
import { getActiveLmuOpponentSourcePaths } from "@raceiq/backend-core/session-capture/storage-activity";
import { flushSessionRecorder, isRecordingSession, isSessionActive } from "@raceiq/backend-core/telemetry/live-pipeline";
import { LMU_TELEMETRY } from "@raceiq/capture-formats/lmu/layout";
import { LMUTelemetrySource } from "@raceiq/game-lmu/source";
import type { LmuLiveContext } from "@raceiq/shared/telemetry/lmu";
import { decodeLmuContext } from "@raceiq/shared/telemetry/lmu-context";
import { markerLapToken } from "@raceiq/lap-replay/server/lap-job-tokens";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import type { LiveWorkerHost } from "../../../src/live-worker/host";
import app from "../../../src/routes/index";
import { createHttpAccess } from "../../../src/runtime/http-access";
import { startHttpServer } from "../../../src/runtime/http-server";
import { attributeSessionToSelf } from "@raceiq/backend-core/test-support/self-attribution";
import { FRAMES_WHILE_BLOCKED, latestSessionId, startLiveWorkerHarness } from "../../support/runtime/live-worker-harness";
import { readLmuRecording, ReplayedLmuMemoryReader, type LmuReplayPlan } from "../../support/runtime/live-worker-lmu-replay";

const FAST: LmuReplayPlan = { paceMs: 4 };
const REAL_TIME: LmuReplayPlan = { paceMs: 10 };

type Harness = Awaited<ReturnType<typeof startLiveWorkerHarness>>;
type RecordedSession = Awaited<ReturnType<Harness["recordedSince"]>>[number];

let harness: Harness;
beforeAll(async () => { harness = await startLiveWorkerHarness("lmu"); });
afterEach(() => harness.stopHosts());
afterAll(() => harness.close());

function replaySource(plan: LmuReplayPlan): LiveWorkerHost {
  const host = harness.createHost(new URL("../../support/runtime/live-worker-lmu-entry.ts", import.meta.url), plan);
  host.setGames(["lmu"]);
  return host;
}

const comparable = ({ identity, laps, packets }: RecordedSession) => ({ identity, laps, packets });

/** Records on this thread through the source used when the worker is switched off. */
async function recordOnMain(): Promise<RecordedSession[]> {
  const since = await latestSessionId();
  const reader = new ReplayedLmuMemoryReader(FAST);
  const source = new LMUTelemetrySource({ reader, rest: false, ports: backendGameHostPorts });
  source.start();
  await reader.exhausted;
  await source.stop();
  await backendGameHostPorts.ingest.finalizeActiveSession("lmu");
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

async function captureManifest(sessionId: number): Promise<string> {
  const session = await db.select({ path: sessions.captureManifestFile }).from(sessions).where(eq(sessions.id, sessionId)).get();
  return canonicalLmuOpponentSourcePath(session!.path!);
}

const activeOpponentSources = (): Promise<string[]> => Promise.all(getActiveLmuOpponentSourcePaths().map(canonicalLmuOpponentSourcePath));

async function connectContextClient(port: number) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const contexts: LmuLiveContext[] = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data));
    if (message.type === "lmu-context") contexts.push(decodeLmuContext(message.lmu)!);
  };
  const { promise: opened, resolve, reject } = Promise.withResolvers<void>();
  socket.onopen = () => {
    socket.send(JSON.stringify({ type: "subscribe", channel: "lmu-context" }));
    resolve();
  };
  socket.onerror = () => reject(new Error("Context client could not connect"));
  await opened;
  return { contexts, close: () => socket.close() };
}

const sequenceOf = ({ key }: LmuLiveContext): number => Number(key.captureSequence);

test("the worker saves the same LMU laps and recording as the main-thread path", async () => {
  const expected = await recordedOnMain();
  const since = await latestSessionId();
  const source = replaySource(FAST);
  const ended = harness.replayEnds();
  source.launch();
  await ended;
  await source.shutDown();
  const actual = await harness.recordedSince(since);
  expect(expected).toHaveLength(1);
  expect(expected[0]!.identity).toMatchObject({ carId: "porsche_911rsr-19_2023", trackId: "spa_2023/spawec" });
  expect(expected[0]!.laps.slice(0, 2).map(({ lapNumber, isValid }) => ({ lapNumber, isValid }))).toEqual([
    { lapNumber: 7, isValid: false }, { lapNumber: 8, isValid: true },
  ]);
  expect(expected[0]!.laps[1]!.sectorTimes).not.toBeNull();
  expect(actual.map(comparable)).toEqual(expected.map(comparable));
}, 240_000);

test("LMU frames queued while the database is busy are shown at once and all recorded", async () => {
  const since = await latestSessionId();
  const dashboard = await harness.connectClient();
  const source = replaySource(REAL_TIME);
  const busyMs = 5_000;
  let packetsShownWhileBusy = 0;
  source.launch();
  try {
    await harness.until(async () => (await latestSessionId()) > since);
    await withDatabaseWrite(async () => {
      await dashboard.takeFrames();
      await Bun.sleep(busyMs);
      const shown = await dashboard.takeFrames();
      const arrivals = shown.map(({ at }) => at);
      packetsShownWhileBusy = new Set(shown.map(({ streamId, sequence }) => `${streamId}:${sequence}`)).size;
      expect(packetsShownWhileBusy).toBeGreaterThan(50);
      expect(Math.max(...arrivals.slice(1).map((at, index) => at - arrivals[index]!))).toBeLessThan(busyMs / 2);
    });
    await Bun.sleep(1_000);
  } finally {
    await source.shutDown();
    await dashboard.close();
  }
  expect(dashboard.failures).toEqual([]);
  const [recorded] = await harness.recordedSince(since);
  await expectUnbrokenRecording(recorded!, packetsShownWhileBusy);
}, 120_000);

test("a full LMU queue fails the recording and tells the driver", async () => {
  const since = await latestSessionId();
  const dashboard = await harness.connectClient();
  const source = replaySource({ ...REAL_TIME, maxPendingBytes: 10_000_000 });
  source.launch();
  try {
    await harness.until(async () => (await latestSessionId()) > since);
    await withDatabaseWrite(() => Bun.sleep(3_000));
    await harness.until(() => dashboard.failures.length > 0);
    expect(dashboard.failures[0]!.sessionId).toBeGreaterThan(since);
  } finally {
    await source.shutDown();
    await dashboard.close();
  }
}, 60_000);

test("the fastest saved lap for the input markers is read by the main thread's pool", async () => {
  await recordedOnMain();
  for (const { id } of await db.select({ id: sessions.id }).from(sessions).all()) await attributeSessionToSelf(id);
  const requested: MarkerLapJob[] = [];
  const markerLapJob: WorkerJob<MarkerLapJob, MarkerReferenceLap | null> = {
    token: markerLapToken,
    prepareLap: true,
    run(job) {
      requested.push(job);
      return null;
    },
  };
  runWorkerJobsInline([markerLapJob]);
  const host = replaySource(FAST);
  host.launch();
  try {
    await harness.until(() => requested.length > 0);
    const lapTimes = requested[0]!.candidates.map(({ lapTimeS }) => lapTimeS);
    expect(lapTimes).toEqual(lapTimes.toSorted((a, b) => a - b));
    expect(lapTimes[0]).toBeGreaterThan(0);
  } finally {
    await host.shutDown();
    runWorkerJobsInline(null);
  }
}, 60_000);

test("LMU frames keep arriving while the main thread is blocked", async () => {
  const since = await latestSessionId();
  const dashboard = await harness.connectClient();
  const source = replaySource(REAL_TIME);
  source.launch();
  try {
    await harness.until(async () => (await dashboard.takeFrames()).some(({ live }) => live));
    await Bun.sleep(1_000);
    expect(dashboard.newLiveFramesWhileBlocked(FRAMES_WHILE_BLOCKED)).toBeGreaterThanOrEqual(FRAMES_WHILE_BLOCKED);
  } finally {
    await source.shutDown();
    await dashboard.close();
  }
  const [recorded] = await harness.recordedSince(since);
  await expectUnbrokenRecording(recorded!, 50);
}, 120_000);

test("closing LMU ends its session, releases its opponent source and queues it for main's index", async () => {
  const since = await latestSessionId();
  const queued: string[] = [];
  const { port1, port2 } = new MessageChannel();
  port2.on("message", (message: { type: string; sourcePath: string }) => {
    if (message.type === "scheduler-enqueue") queued.push(message.sourcePath);
  });
  const stopObserving = setLmuOpponentIndexTestPortForTest(port1);
  const source = replaySource(REAL_TIME);
  source.launch();
  try {
    const sessionId = await recordingStarts(since);
    await Bun.sleep(1_500);
    const [active, ...others] = await activeOpponentSources();
    expect(active).toBeDefined();
    expect(others).toEqual([]);
    expect(queued).toEqual([]);

    source.setGames([]);
    await harness.until(() => !isSessionActive() && !isRecordingSession(sessionId));
    await harness.until(() => getActiveLmuOpponentSourcePaths().length === 0 && queued.length > 0);
    expect(active).toBe(await captureManifest(sessionId));
    expect([...new Set(queued)]).toEqual([active!]);
  } finally {
    await source.shutDown();
    stopObserving();
    port1.close();
    port2.close();
  }
  const recorded = await harness.recordedSince(since);
  expect(recorded).toHaveLength(1);
  await expectUnbrokenRecording(recorded[0]!, 50);
}, 120_000);

test("a crashed worker releases its LMU opponent source, restarts and keeps the finished lap", async () => {
  const [whole] = await recordedOnMain();
  harness.errors.length = 0;
  const since = await latestSessionId();
  const dashboard = await harness.connectClient();
  const source = replaySource(FAST);
  source.launch();
  try {
    const crashedSession = await recordingStarts(since);
    await harness.until(() => harness.hasReadableLapSince(since));
    const [crashedSource] = getActiveLmuOpponentSourcePaths();
    expect(crashedSource).toBeDefined();
    await dashboard.takeFrames();
    const crashedAt = Date.now();
    harness.crashWorker();
    await harness.until(() => !getActiveLmuOpponentSourcePaths().includes(crashedSource!));
    await recordingStarts(crashedSession);
    await harness.until(async () => (await dashboard.takeFrames()).some(({ live, at }) => live && at > crashedAt + 500));
    await harness.until(() => getActiveLmuOpponentSourcePaths().length > 0);
    expect(getActiveLmuOpponentSourcePaths()).not.toContain(crashedSource!);
    expect(harness.errors.join("\n")).toContain("Worker exited unexpectedly");
  } finally {
    await source.shutDown();
    await dashboard.close();
  }
  expect(getActiveLmuOpponentSourcePaths()).toEqual([]);
  await runSessionCaptureMaintenanceNow();
  const [crashed] = await harness.recordedSince(since);
  expect(crashed!.laps[0]).toEqual(whole!.laps[0]!);
  await expectUnbrokenRecording(crashed!, whole!.laps[0]!.rawFrameCount! - 1);
}, 120_000);

test("dashboards on main's socket get the worker's LMU context, and a late one gets the last", async () => {
  const recording = readLmuRecording();
  const server = startHttpServer({ app, port: 0, staticDir: null, devPublicDir: null, access: await createHttpAccess({ NODE_ENV: "production" }) });
  const early = await connectContextClient(server.port!);
  const source = replaySource(REAL_TIME);
  source.launch();
  try {
    const active = () => early.contexts.filter(({ status }) => status === "active");
    await harness.until(() => active().length >= 4);

    const latestBeforeJoining = active().at(-1)!;
    const joining = await connectContextClient(server.port!);
    await harness.until(() => joining.contexts.length > 0 && sequenceOf(early.contexts.at(-1)!) >= sequenceOf(joining.contexts[0]!));
    expect(sequenceOf(joining.contexts[0]!)).toBeGreaterThanOrEqual(sequenceOf(latestBeforeJoining));
    expect(early.contexts).toContainEqual(joining.contexts[0]!);
    joining.close();

    source.setGames([]);
    await harness.until(() => early.contexts.at(-1)!.status === "unavailable");
    const late = await connectContextClient(server.port!);
    await harness.until(() => late.contexts.length > 0);
    expect(late.contexts).toEqual([early.contexts.at(-1)!]);
    late.close();

    early.close();
    await harness.until(() => !wsManager.wantsLmuContext);
    const alone = await connectContextClient(server.port!);
    await harness.until(() => alone.contexts.length > 0);
    expect(alone.contexts).toEqual([early.contexts.at(-1)!]);
    alone.close();

    const streamed = active();
    const sequences = streamed.map(sequenceOf);
    expect(sequences).toEqual([...new Set(sequences)].toSorted((a, b) => a - b));
    expect(new Set(early.contexts.slice(-streamed.length - 1).map(({ key }) => key.sessionKey)).size).toBe(1);
    expect(streamed.map(({ key: { frameTime }, playerVehicleId }) => ({ frameTime, playerVehicleId }))).toEqual(
      sequences.map((sequence) => {
        const { telemetry } = recording[sequence - 1]!;
        return {
          frameTime: { domain: "session" as const, milliseconds: telemetry.readDoubleLE(LMU_TELEMETRY.elapsedTime) * 1_000 },
          playerVehicleId: telemetry.readInt32LE(LMU_TELEMETRY.id),
        };
      }),
    );
  } finally {
    await source.shutDown();
    early.close();
    void server.stop(true);
  }
}, 60_000);
