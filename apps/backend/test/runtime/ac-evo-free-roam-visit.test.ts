import { afterAll, expect, spyOn, test } from "bun:test";
import { db } from "@raceiq/db";
import { laps, sessions, timeAttackRuns } from "@raceiq/db/schema";
import { and, eq, gt } from "drizzle-orm";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { reprocessSession } from "@raceiq/backend-core/session-capture/reprocess";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { drainSessionRecorderWrites, flushStaleSession } from "@raceiq/backend-core/telemetry/live-pipeline";
import { AcEvoSharedMemoryReader } from "@raceiq/game-ac-evo/shared-memory";
import { readCString } from "@raceiq/game-ac-evo/utils";
import { GRAPHICS_EVO, SESSION_STATE } from "@raceiq/capture-formats/ac-evo/structs";
import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import { ReplayedKunosMemoryReader } from "@raceiq/test-support/recordings/replayed-kunos-memory-reader";
import { materializeRawFixture } from "@raceiq/test-support/data/materialize-recording-fixtures";
import { initServerGameAdapters } from "../../src/games/init";

/** Same real Eifel capture as `ac-evo-time-attack.test.ts`: free driving, an aborted attempt, then one finished run. */
const FIXTURE = "packages/test-fixtures/artifacts/sessions/ac-evo-eifel-time-attack-2026-12-10/fixture.json";
const REPLAY_START_FRAME = 33_300;
const REPLAY_END_FRAME = 52_729;
const FRAME_STRIDE = 6;
const EIFEL = JSON.stringify(["Eifel", "Freeroam"]);
const STALE_GAP_MS = 60_000;
const RUN_PHASE = "Session";
const phaseOf = (graphics: Buffer): string => readCString(graphics, GRAPHICS_EVO.session_state_base.offset + SESSION_STATE.phase_name, 33);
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

/** Replays the capture; when the first attempt ends, time jumps past the stale-session timeout and the 5 s timer fires. */
async function replayVisitWithGap(): Promise<void> {
  const frames = readKunosFrames(await materializeRawFixture(FIXTURE))
    .slice(REPLAY_START_FRAME, REPLAY_END_FRAME).filter((_, index) => index % FRAME_STRIDE === 0);
  const firstAttemptEnd = frames.findIndex((frame, index) =>
    index > 0 && phaseOf(frames[index - 1]!.graphics) === RUN_PHASE && phaseOf(frame.graphics) !== RUN_PHASE);
  expect(firstAttemptEnd).toBeGreaterThan(0);

  let skewMs = 0;
  const realNow = Date.now.bind(Date);
  const clock = spyOn(Date, "now").mockImplementation(() => realNow() + skewMs);
  let staleCheck: Promise<void> = Promise.resolve();
  const memoryReader = new HookedReplayReader(frames, (index) => {
    if (index === firstAttemptEnd + 1) {
      skewMs += STALE_GAP_MS;
      staleCheck = flushStaleSession();
    }
  });
  const source = new AcEvoSharedMemoryReader({ ports: backendGameHostPorts, memoryReader, enableMetrics: false });
  try {
    source.start();
    await memoryReader.exhausted;
    await source.stop();
    await staleCheck;
    await drainSessionRecorderWrites();
  } finally {
    clock.mockRestore();
    await source.stop();
  }
}

test("a free-roam visit stays one session across runs separated by more than the stale timeout", async () => {
  initServerGameAdapters();
  const baseline = Math.max(0, ...(await db.select({ id: sessions.id }).from(sessions).all()).map(row => row.id));
  await replayVisitWithGap();

  const recorded = await newSessions(baseline);
  expect(recorded.map(session => session.trackId)).toEqual([EIFEL]);
  const sessionLaps = await db.select().from(laps).where(eq(laps.sessionId, recorded[0]!.id)).orderBy(laps.lapNumber).all();
  expect(sessionLaps.map(lap => [lap.isValid, lap.invalidReason])).toEqual([[false, "car reset"], [false, "car reset"]]);
}, 120_000);

test("reprocessing a free-roam session keeps its runs, including laps the replay detects anew", async () => {
  initServerGameAdapters();
  const baseline = Math.max(0, ...(await db.select({ id: sessions.id }).from(sessions).all()).map(row => row.id));
  await replayVisitWithGap();
  const [session] = await newSessions(baseline);
  const before = await db.select().from(laps).where(eq(laps.sessionId, session!.id)).orderBy(laps.lapNumber).all();
  const finished = before[1]!;
  const [run] = await db.select().from(timeAttackRuns).where(eq(timeAttackRuns.lapId, finished.id)).all();
  expect(run).toMatchObject({ map: "eifel", routeId: "ta_meuspath_nurburg_uphill" });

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
