import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import { insertLap, updateCapturedLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { insertSession } from "@raceiq/backend-core/db/session-queries";
import { STABLE_PIT_PACKETS } from "@raceiq/backend-core/experiments/live-drive";
import { onExperimentRunEvent, type ExperimentRunEvent } from "@raceiq/backend-core/experiments/run-events";
import {
  assignRunLaps,
  confirmRunSetup,
  endRun,
  getOpenRunView,
  liveGameLost,
  observeLiveSession,
  pauseOpenRunOnStartup,
  startRun,
  syncOpenRun,
} from "@raceiq/backend-core/experiments/run-service";
import { db } from "@raceiq/db";
import { createExperiment, getExperiment, setSessionHead } from "@raceiq/db/experiment-queries";
import { createExperimentVersion } from "@raceiq/db/experiment-version-queries";
import { experiments, laps, sessions } from "@raceiq/db/schema";
import { getAllF1Cars } from "@raceiq/game-f1-2025-metadata/racing/cars/f1";
import { getF1Tracks } from "@raceiq/game-f1-2025-metadata/racing/tracks/catalogs/f1";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initServerGameAdapters } from "../../../../src/games/init";
import { registerExperimentRunComparator } from "../../../../src/runtime/experiment-runs";

initServerGameAdapters();

const CAR = "Test GT3";
const GP = "test-gp";
const INDY = "test-indy";

const at = (pitStatus: "out" | "in_pit" | undefined = undefined, lapNumber = 1, lapClockSec = 0) =>
  ({ gameId: "ac-evo", LapNumber: lapNumber, CurrentLap: lapClockSec, acc: { pitStatus } }) as TelemetryPacket;

describe("experiment runs", () => {
  const sessionIds: number[] = [];
  const experimentIds: number[] = [];
  const events: ExperimentRunEvent[] = [];
  let unsubscribe: () => void;

  async function liveSession(trackId = GP, sessionType = "practice", packet = at()) {
    const sessionId = await insertSession(CAR, trackId, "ac-evo", sessionType);
    sessionIds.push(sessionId);
    await observeLiveSession({ sessionId, gameId: "ac-evo", carId: CAR, trackId }, packet);
    return sessionId;
  }

  async function pits(sessionId: number, ...states: ("out" | "in_pit")[]) {
    for (const state of states) {
      for (let count = 0; count < STABLE_PIT_PACKETS; count++) {
        await observeLiveSession({ sessionId, gameId: "ac-evo", carId: CAR, trackId: GP }, at(state));
      }
    }
  }

  async function experiment() {
    const id = await createExperiment({ gameId: "ac-evo", name: "Run test", carId: CAR, trackId: GP });
    experimentIds.push(id);
    return id;
  }

  async function version(experimentId: number, number: number, parentVersionId: number | null = null) {
    const id = await createExperimentVersion({ experimentId, version: number, label: `v${number}`, setupPath: `/setups/v${number}.carsetup`, parentVersionId, kind: "setup" });
    await setSessionHead(experimentId, id);
    return id;
  }

  function lap(sessionId: number, lapTime = 90, invalidReason: string | null = null) {
    return insertLap(sessionId, 1, lapTime, invalidReason === null, null, 0, null, null, invalidReason, null, null);
  }

  const storedLap = (id: number) => db.select().from(laps).where(eq(laps.id, id)).get();

  beforeEach(async () => {
    registerExperimentRunComparator();
    const open = await getOpenRunView();
    if (open) await endRun(open.id);
    await pauseOpenRunOnStartup();
    events.length = 0;
    unsubscribe = onExperimentRunEvent((event) => events.push(event));
  });

  afterEach(async () => {
    unsubscribe();
    const open = await getOpenRunView();
    if (open) await endRun(open.id);
    if (sessionIds.length) {
      await db.delete(laps).where(inArray(laps.sessionId, sessionIds)).run();
      await db.delete(sessions).where(inArray(sessions.id, sessionIds)).run();
    }
    if (experimentIds.length) await db.delete(experiments).where(inArray(experiments.id, experimentIds)).run();
    sessionIds.length = 0;
    experimentIds.length = 0;
  });

  test("an experiment saved with names only starts for that car and track, and never for the live one", async () => {
    const [car, otherCar] = getAllF1Cars();
    const [[trackId, track], [otherTrackId]] = [...getF1Tracks()];
    const named = async (carName: string | null) => {
      const id = await createExperiment({ gameId: "f1-2025", name: "Names", carName, trackName: track.name });
      experimentIds.push(id);
      return id;
    };
    const known = await named(car.name);
    const sessionId = await insertSession(otherCar.id, String(otherTrackId), "f1-2025", "practice");
    sessionIds.push(sessionId);
    await expect(startRun(await named("My team car"), {})).rejects.toMatchObject({ code: "car-required" });
    const run = await startRun(known, {});
    expect(await getExperiment(known)).toMatchObject({ carId: car.id, trackId: String(trackId) });
    await endRun(run.id);

    const fresh = await named(car.name);
    await observeLiveSession({ sessionId, gameId: "f1-2025", carId: otherCar.id, trackId: String(trackId) }, { ...at(), gameId: "f1-2025" });
    await expect(startRun(fresh, {})).rejects.toMatchObject({ code: "identity-mismatch" });
    expect((await getExperiment(fresh))?.carId).toBeNull();
  });

  test("AC Evo's own spelling of a car counts as the catalog car", async () => {
    const id = await createExperiment({ gameId: "ac-evo", name: "Spelling", carId: "Ferrari SF-25", trackId: GP });
    experimentIds.push(id);
    const drive = async (carId: string) => {
      const sessionId = await insertSession(carId, GP, "ac-evo", "practice");
      sessionIds.push(sessionId);
      await observeLiveSession({ sessionId, gameId: "ac-evo", carId, trackId: GP }, at());
      return sessionId;
    };
    const sessionId = await drive("Ferrari SF25");
    const run = await startRun(id, {});
    expect(await storedLap(await lap(sessionId))).toMatchObject({ experimentRunId: run.id });

    const laterSession = await drive("Ferrari SF25");
    expect(await storedLap(await lap(laterSession))).toMatchObject({ experimentRunId: run.id });

    await drive("Ferrari 296 GT3");
    expect((await endRun(run.id)).endReason).toBe("identity-changed");
    await expect(startRun(id, {})).rejects.toMatchObject({ code: "identity-mismatch" });
  });

  test("concurrent starts open one run", async () => {
    const id = await experiment();
    await liveSession();
    const results = await Promise.allSettled([startRun(id, {}), startRun(id, {})]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: "run-open", run: { experimentId: id } });
  });

  test("laps before confirmation stay unassigned until added", async () => {
    const id = await experiment();
    const v1 = await version(id, 1);
    const sessionId = await liveSession();
    const run = await startRun(id, { targetLaps: 3 });
    expect(run.state).toBe("waiting-setup");

    const early = await lap(sessionId);
    await confirmRunSetup(run.id, v1);
    const counted = await lap(sessionId);

    expect(await storedLap(early)).toMatchObject({ experimentRunId: run.id, experimentVersionId: null });
    expect(await storedLap(counted)).toMatchObject({ experimentRunId: run.id, experimentVersionId: v1 });
    expect(await getOpenRunView()).toMatchObject({ cleanLaps: 1, unassignedLapIds: [early] });
    expect(await assignRunLaps(run.id, v1, [early])).toMatchObject({ cleanLaps: 2, unassignedLapIds: [] });
    await expect(assignRunLaps(run.id, v1, [early])).rejects.toMatchObject({ code: "lap-not-unassigned" });
  });

  test("a provisional lap completed in place joins the run open at completion", async () => {
    const id = await experiment();
    const sessionId = await liveSession();
    const provisional = await insertLap(sessionId, 1, 40, false, 0, 10, null, null, "incomplete", null, null);
    expect((await storedLap(provisional))!.experimentRunId).toBeNull();
    const run = await startRun(id, {});

    await updateCapturedLap(provisional, sessionId, 1, 90, true, 0, 20, null, null, null, null, null);
    expect(await storedLap(provisional)).toMatchObject({ lapTime: 90, experimentId: id, experimentRunId: run.id });
  });

  test("another layout ends the run and its lap never joins", async () => {
    const id = await experiment();
    await liveSession();
    const run = await startRun(id, {});

    const indy = await liveSession(INDY);
    const lapId = await lap(indy);

    expect(await storedLap(lapId)).toMatchObject({ experimentId: null, experimentRunId: null });
    expect(await getOpenRunView()).toBeNull();
    expect((await endRun(run.id)).endReason).toBe("identity-changed");
    expect(events.filter((event) => event.kind !== "setup-found" && event.run.state === "ended")).toHaveLength(1);
  });

  test("race laps and laps of recordings that were not live are left out", async () => {
    const id = await experiment();
    const sessionId = await liveSession(GP, "race");
    await startRun(id, {});

    const raceLap = await lap(sessionId);
    const imported = await insertSession(CAR, GP, "ac-evo", "practice");
    sessionIds.push(imported);
    const importedLap = await lap(imported);

    expect(await storedLap(raceLap)).toMatchObject({ experimentRunId: null });
    expect(await storedLap(importedLap)).toMatchObject({ experimentRunId: null });
    expect(await getOpenRunView()).toMatchObject({ cleanLaps: 0, lastLap: { id: raceLap, counted: false, reason: "session-type" } });
  });

  test("a lost game pauses the run and the same car and track resumes it", async () => {
    const id = await experiment();
    const sessionId = await liveSession();
    const run = await startRun(id, {});

    await liveGameLost();
    expect(await getOpenRunView()).toMatchObject({ state: "paused", pauseReason: "game-disconnected" });
    expect(await storedLap(await lap(sessionId))).toMatchObject({ experimentRunId: null });

    await liveSession();
    const resumed = await getOpenRunView();
    expect(resumed).toMatchObject({ id: run.id, state: "recording", pauseReason: null });
    expect(resumed!.revision).toBeGreaterThan(run.revision);
  });

  test("moving HEAD restarts the count and rejects the old confirmation", async () => {
    const id = await experiment();
    const v1 = await version(id, 1);
    const sessionId = await liveSession();
    const run = await startRun(id, {});
    await confirmRunSetup(run.id, v1);
    await lap(sessionId);

    const v2 = await version(id, 2, v1);
    await syncOpenRun();

    expect(events.at(-1)).toMatchObject({ run: { state: "waiting-setup", version: { id: v2 }, comparedVersion: { id: v1 }, cleanLaps: 0 } });
    await expect(confirmRunSetup(run.id, v1)).rejects.toMatchObject({ code: "version-changed" });
  });

  test("a verdict needs three clean laps on both versions", async () => {
    const id = await experiment();
    const v1 = await version(id, 1);
    const sessionId = await liveSession();
    const first = await startRun(id, { targetLaps: 3 });
    await confirmRunSetup(first.id, v1);
    for (const time of [91, 91.1, 91.2]) await lap(sessionId, time);
    await endRun(first.id);

    const v2 = await version(id, 2, v1);
    const second = await startRun(id, { targetLaps: 3 });
    await confirmRunSetup(second.id, v2);
    await lap(sessionId, 89);
    await lap(sessionId, 89.1);
    await lap(sessionId, 95, "track limits");
    expect(await getOpenRunView()).toMatchObject({ cleanLaps: 2, verdict: null, lastLap: { reason: "track-limits" } });

    await lap(sessionId, 89.2);
    const reached = await getOpenRunView();
    expect(reached).toMatchObject({ cleanLaps: 3, verdict: "faster" });
    expect(reached!.verdictDeltaSec).toBeCloseTo(-2, 1);
    expect(events.at(-1)?.kind).toBe("target-reached");
  });

  test("a restart keeps the outing and only knows the pits again from the next packet", async () => {
    const id = await experiment();
    const sessionId = await liveSession();
    await startRun(id, {});
    await lap(sessionId);
    await pits(sessionId, "out", "in_pit");
    expect(await getOpenRunView()).toMatchObject({ outing: 1, inPits: true });
    const parked = (await getOpenRunView())!;
    await pits(sessionId, "out");
    const second = (await getOpenRunView())!;
    expect(second).toMatchObject({ outing: 2, inPits: false });
    expect(second.revision).toBeGreaterThan(parked.revision);

    await pauseOpenRunOnStartup();
    expect(await getOpenRunView()).toMatchObject({ outing: 2, inPits: null });
    const afterRestart = await liveSession(GP, "practice", at("out", 1, 5));
    expect(await getOpenRunView()).toMatchObject({ state: "recording", outing: 2, inPits: false });
    expect(await storedLap(await lap(afterRestart))).toMatchObject({ experimentOuting: 2 });
  });

  test("a restart in the pits still starts the next outing on the way out", async () => {
    const id = await experiment();
    const sessionId = await liveSession();
    await startRun(id, {});
    await lap(sessionId);
    await pauseOpenRunOnStartup();
    const afterRestart = await liveSession(GP, "practice", at("in_pit"));
    await pits(afterRestart, "in_pit", "out");
    expect((await getOpenRunView())!.outing).toBe(2);
  });

  test("a new version starts the next outing and leaves earlier laps alone", async () => {
    const id = await experiment();
    const v1 = await version(id, 1);
    const sessionId = await liveSession();
    const run = await startRun(id, {});
    await confirmRunSetup(run.id, v1);
    const before = await lap(sessionId, 91);

    const v2 = await version(id, 2, v1);
    await confirmRunSetup(run.id, v2);
    const after = await lap(sessionId, 90);
    await lap(sessionId, 95, "track limits");

    expect(await storedLap(before)).toMatchObject({ experimentVersionId: v1, experimentOuting: 1 });
    expect(await storedLap(after)).toMatchObject({ experimentVersionId: v2, experimentOuting: 2 });
    expect(await getOpenRunView()).toMatchObject({ outing: 2, outings: [{ number: 2, cleanLaps: 1, lapCount: 2, bestLapSec: 90 }] });
  });

  test("a lap that ends in the pits belongs to the outing that is ending, even when the version changes there", async () => {
    const id = await experiment();
    const v1 = await version(id, 1);
    const sessionId = await liveSession();
    const run = await startRun(id, {});
    await confirmRunSetup(run.id, v1);
    await lap(sessionId);
    await pits(sessionId, "out", "in_pit");
    await version(id, 2, v1);

    expect(await storedLap(await lap(sessionId, 120, "inlap"))).toMatchObject({ experimentOuting: 1 });
    await pits(sessionId, "out");
    expect((await getOpenRunView())!.outing).toBe(2);
  });

  test("a lap added by hand keeps the outing it was driven in", async () => {
    const id = await experiment();
    const v1 = await version(id, 1);
    const sessionId = await liveSession();
    const run = await startRun(id, {});
    const early = await lap(sessionId, 92);
    await pits(sessionId, "out", "in_pit", "out");
    await confirmRunSetup(run.id, v1);

    const view = await assignRunLaps(run.id, v1, [early]);
    expect(await storedLap(early)).toMatchObject({ experimentVersionId: v1, experimentOuting: 1 });
    expect(view).toMatchObject({ outing: 2, outings: [{ number: 1, cleanLaps: 1, lapCount: 1, bestLapSec: 92 }] });
  });

  test("a run started in the pits stays on its first outing when the car drives out", async () => {
    const id = await experiment();
    const sessionId = await liveSession(GP, "practice", at("in_pit"));
    await pits(sessionId, "in_pit");
    await startRun(id, {});
    await lap(sessionId, 60, "pit lap");
    await pits(sessionId, "out");
    expect((await getOpenRunView())!.outing).toBe(1);
  });

  test("a lap saved after the next session began keeps its outing and moves the run on", async () => {
    const id = await experiment();
    const first = await liveSession(GP, "practice", at("out", 3, 40));
    await startRun(id, {});
    const second = await liveSession(GP, "practice", at("out", 1, 0));
    expect((await getOpenRunView())!.outing).toBe(1);

    expect(await storedLap(await lap(first))).toMatchObject({ experimentOuting: 1 });
    expect((await getOpenRunView())!.outing).toBe(2);
    expect(await storedLap(await lap(second))).toMatchObject({ experimentOuting: 2 });
  });
});
