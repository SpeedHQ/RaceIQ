import { afterAll, expect, test } from "bun:test";
import { db } from "@raceiq/db";
import { laps, sessions, timeAttackRuns } from "@raceiq/db/schema";
import { and, eq, gt } from "drizzle-orm";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { reprocessSession } from "@raceiq/backend-core/session-capture/reprocess";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { drainSessionRecorderWrites, flushStaleSession, LiveTelemetryPipeline } from "@raceiq/backend-core/telemetry/live-pipeline";
import { RealDbAdapter } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { subscribeParserSource } from "@raceiq/backend-core/games/packet-dispatch";
import { DirectSessionRecorderAdapter } from "@raceiq/backend-core/session-capture/direct-recorder";
import { NullWsAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { GameHostPorts } from "@raceiq/game-sdk/games/host-ports";
import { AcEvoSharedMemoryReader } from "@raceiq/game-ac-evo/shared-memory";
import { createAcEvoParserCache, parseAcEvoBuffers } from "@raceiq/game-ac-evo/parser";
import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import { ReplayedKunosMemoryReader } from "@raceiq/test-support/recordings/replayed-kunos-memory-reader";
import { materializeRawFixture } from "@raceiq/test-support/data/materialize-recording-fixtures";
import { installScaledReplayClock } from "@raceiq/test-support/recordings/scaled-replay-clock";
import { initServerGameAdapters } from "../../../src/games/init";

/** Same real Eifel capture as `ac-evo-time-attack.test.ts`: an attempt ended by Restart Activity, then one finished run. */
const FIXTURE = "packages/test-fixtures/artifacts/sessions/ac-evo-eifel-restart-2026-12-12/fixture.json";
const FRAME_STRIDE = 3;
const EIFEL = JSON.stringify(["Eifel", "Freeroam"]);
const STALE_GAP_MS = 60_000;
interface LatestBuffers { physics: Buffer | null; graphics: Buffer | null; staticData: Buffer | null }
registerDriverProfileLapNotifier(() => {});

/** Calls `onFrame(index)` as each frame is handed to the capture pipeline. */
class HookedReplayReader extends ReplayedKunosMemoryReader {
  private served = 0;
  constructor(frames: ConstructorParameters<typeof ReplayedKunosMemoryReader>[0], private readonly onFrame: (index: number) => void) {
    super(frames);
  }
  override getLatestBuffers(): LatestBuffers {
    const buffers = super.getLatestBuffers();
    this.onFrame(this.served++);
    return buffers;
  }
}

const created: number[] = [];
afterAll(async () => {
  await backendGameHostPorts.ingest.finalizeActiveSession("ac-evo");
  for (const id of created) await deleteSession(id);
});

async function newSessions(baseline: number) {
  const rows = await db.select().from(sessions).where(and(eq(sessions.gameId, "ac-evo"), gt(sessions.id, baseline))).all();
  for (const row of rows) if (!created.includes(row.id)) created.push(row.id);
  return rows;
}

/** Replays the capture; when the restart zeroes the run timer, time jumps past the stale-session timeout and the 5 s timer fires. */
async function replayVisitWithGap(ports: GameHostPorts = backendGameHostPorts, flushStale = flushStaleSession): Promise<void> {
  const frames = readKunosFrames("ac-evo", await materializeRawFixture(FIXTURE)).filter((_, index) => index % FRAME_STRIDE === 0);
  const cache = createAcEvoParserCache();
  const runTimes = frames.map(frame => parseAcEvoBuffers(frame.physics, frame.graphics, frame.staticData, cache)?.CurrentLap ?? 0);
  const firstAttemptEnd = runTimes.findIndex((time, index) => index > 0 && runTimes[index - 1]! > 2 && time <= 2);
  expect(firstAttemptEnd).toBeGreaterThan(0);

  let skewMs = 0;
  let staleCheck: Promise<void> = Promise.resolve();
  const memoryReader = new HookedReplayReader(frames, (index) => {
    if (index === firstAttemptEnd + 1) {
      skewMs += STALE_GAP_MS;
      staleCheck = flushStale();
    }
  });
  const source = new AcEvoSharedMemoryReader({ ports, memoryReader, enableMetrics: false });
  const restoreClock = installScaledReplayClock(() => skewMs);
  try {
    source.start();
    await memoryReader.exhausted;
    await source.stop();
    await staleCheck;
  } finally {
    restoreClock();
    await source.stop();
  }
  await drainSessionRecorderWrites();
}

async function recordVisit() {
  initServerGameAdapters();
  const baseline = Math.max(0, ...(await db.select({ id: sessions.id }).from(sessions).all()).map(row => row.id));
  await replayVisitWithGap();
  const recorded = await newSessions(baseline);
  const sessionLaps = await db.select().from(laps).where(eq(laps.sessionId, recorded[0]!.id)).orderBy(laps.lapNumber).all();
  return { recorded, sessionLaps };
}
let visit: ReturnType<typeof recordVisit> | undefined;
/** Replays once for both tests; the rows are read before any test changes the session. */
const recordedVisit = () => visit ??= recordVisit();

test("a free-roam visit stays one session across runs separated by more than the stale timeout", async () => {
  const { recorded, sessionLaps } = await recordedVisit();
  expect(recorded.map(session => session.trackId)).toEqual([EIFEL]);
  expect(sessionLaps.map(lap => [lap.isValid, lap.invalidReason])).toEqual([[false, "restarted"], [false, "car reset"]]);
}, 120_000);

test("reprocessing a free-roam session keeps its runs, including laps the replay detects anew", async () => {
  initServerGameAdapters();
  const baseline = Math.max(0, ...(await db.select({ id: sessions.id }).from(sessions).all()).map(row => row.id));
  // Without a native origin the deleted lap is not a protected original, so the replay may re-create it.
  const pipeline = new LiveTelemetryPipeline(new RealDbAdapter({ notifyDriverProfile: false }), new NullWsAdapter(), {
    recorder: new DirectSessionRecorderAdapter("mine"), skipHistorySeeding: true, skipDevState: true,
  });
  const unsubscribe = subscribeParserSource((input) => pipeline.captureParserSource(input));
  try {
    await replayVisitWithGap({ ...backendGameHostPorts, ingest: {
      ...backendGameHostPorts.ingest,
      processPacket: (packet, source, frameTimeMs) => pipeline.processPacket(packet, source, frameTimeMs),
      finalizeActiveSession: () => pipeline.finalizeCurrentSession(),
    } }, () => pipeline.flushStaleSession());
  } finally {
    unsubscribe();
    await pipeline.finalizeCurrentSession();
  }
  const [session] = await newSessions(baseline);
  const before = await db.select().from(laps).where(eq(laps.sessionId, session!.id)).orderBy(laps.lapNumber).all();
  const finished = before[1]!;
  const [run] = await db.select().from(timeAttackRuns).where(eq(timeAttackRuns.lapId, finished.id)).all();
  expect(run).toMatchObject({ map: "eifel", routeId: "ta_verborgene_strecke" });

  // Drop the finished lap (its run cascades) and the detector version so the replay takes the replace path and must re-create both.
  await db.delete(laps).where(eq(laps.id, finished.id)).run();
  await db.update(sessions).set({ lapDetectorVersion: null }).where(eq(sessions.id, session!.id)).run();
  expect((await reprocessSession(session!.id)).strategy).toBe("replace");

  const after = await db.select().from(laps).where(eq(laps.sessionId, session!.id)).orderBy(laps.lapNumber).all();
  expect(after).toHaveLength(2);
  const rebuilt = await db.select().from(timeAttackRuns).where(eq(timeAttackRuns.lapId, after[1]!.id)).all();
  expect(rebuilt).toEqual([{ ...run!, lapId: after[1]!.id }]);
  // The aborted attempt is no run.
  expect(await db.select().from(timeAttackRuns).where(eq(timeAttackRuns.lapId, after[0]!.id)).all()).toHaveLength(0);
}, 120_000);
