import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { desc, eq, gt } from "drizzle-orm";
import { db } from "@raceiq/db";
import { createExperiment, setSessionHead } from "@raceiq/db/experiment-queries";
import { createExperimentVersion } from "@raceiq/db/experiment-version-queries";
import { experiments, laps, sessions } from "@raceiq/db/schema";
import { onExperimentRunEvent, type ExperimentRunEvent } from "@raceiq/backend-core/experiments/run-events";
import { endRun, getOpenRunView, startRun } from "@raceiq/backend-core/experiments/run-service";
import type { AccReplayPlan } from "../../support/runtime/live-worker-acc-replay";
import { startLiveWorkerHarness } from "../../support/runtime/live-worker-harness";

const TWO_LAPS: AccReplayPlan = { stride: 20, to: 13_658 };

let harness: Awaited<ReturnType<typeof startLiveWorkerHarness>>;
beforeAll(async () => { harness = await startLiveWorkerHarness("acc"); });
afterEach(() => harness.stopHosts());
afterAll(() => harness.close());

async function recordOnWorker(): Promise<void> {
  const host = harness.createHost(new URL("../../support/runtime/live-worker-acc-entry.ts", import.meta.url), TWO_LAPS);
  host.setGames(["acc"]);
  const ended = harness.replayEnds();
  host.launch();
  await ended;
  await host.shutDown();
}

test("laps read by the worker are judged by the open experiment run and reported on the main thread", async () => {
  await recordOnWorker();
  const recorded = (await db.select().from(sessions).orderBy(desc(sessions.id)).limit(1).get())!;
  const experimentId = await createExperiment({ gameId: "acc", name: "Live worker", carId: recorded.carId, trackId: recorded.trackId });
  const versionId = await createExperimentVersion({ experimentId, version: 1, label: "v1", kind: "drill" });
  await setSessionHead(experimentId, versionId);
  const run = await startRun(experimentId, { targetLaps: 5, allowUnknownSession: true });
  const events: ExperimentRunEvent[] = [];
  const unsubscribe = onExperimentRunEvent((event) => { events.push(event); });
  try {
    await recordOnWorker();
    const saved = await db.select({ id: laps.id }).from(laps).where(gt(laps.sessionId, recorded.id)).all();
    expect(saved.length).toBeGreaterThanOrEqual(2);
    await harness.until(() => events.filter(({ kind }) => kind === "lap-rejected").length === saved.length);
    expect(await getOpenRunView()).toMatchObject({ id: run.id, state: "paused", pauseReason: "game-disconnected", lastLap: { id: saved.at(-1)!.id, counted: false } });
  } finally {
    unsubscribe();
    await endRun(run.id);
    await db.delete(experiments).where(eq(experiments.id, experimentId));
  }
}, 60_000);
