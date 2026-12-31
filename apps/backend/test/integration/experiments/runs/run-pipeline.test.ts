import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { eq, inArray, sql } from "drizzle-orm";
import { STABLE_PIT_PACKETS } from "@raceiq/backend-core/experiments/live-drive";
import { liveGameLost, pauseOpenRunOnStartup } from "@raceiq/backend-core/experiments/run-service";
import { onExperimentRunEvent, type ExperimentRunEvent } from "@raceiq/backend-core/experiments/run-events";
import { LiveTelemetryPipeline, stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { RealDbAdapter } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { db } from "@raceiq/db";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { createExperiment, setSessionHead } from "@raceiq/db/experiment-queries";
import { createExperimentVersion } from "@raceiq/db/experiment-version-queries";
import { experiments, laps, sessions } from "@raceiq/db/schema";
import { readAcEvoPackets } from "@raceiq/game-ac-evo/test-support/recordings";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { NullSessionRecorderAdapter, NullWsAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initServerGameAdapters } from "../../../../src/games/init";
import app from "../../../../src/routes/index";
import { registerExperimentRunComparator } from "../../../../src/runtime/experiment-runs";

initGameAdapters();
initServerGameAdapters();

const FIXTURE = "packages/test-fixtures/artifacts/sessions/ac-evo-2026-04-15T17-12-25-825Z.bin.gz";
const CAR = "Porsche 992 GT3 R Rennsport";
const INDY = JSON.stringify(["Brands Hatch", "Indy"]);
const GP = JSON.stringify(["Brands Hatch", "GP"]);

let template: TelemetryPacket;
let pipeline: LiveTelemetryPipeline;
let events: ExperimentRunEvent[] = [];
const lastEventRun = () => {
  const event = events.at(-1);
  return event && "run" in event ? event.run : null;
};
let stopEvents: () => void;
const experimentIds: number[] = [];

const gameStarts = (adapter = new RealDbAdapter({ notifyDriverProfile: false })) => new LiveTelemetryPipeline(adapter, new NullWsAdapter(), {
  bypassPacketRateFilter: true,
  skipHistorySeeding: true,
  skipDevState: true,
  recorder: new NullSessionRecorderAdapter(),
  experimentRuns: true,
});

interface Drive {
  from?: number;
  laps: number[];
  sessionType?: string;
  carId?: string;
  trackId?: string;
}

/** Drives full laps and then the first metres of the next one, so every lap in `laps` is completed. */
async function drive({ from = 1, laps: lapTimes, sessionType = "practice", carId = CAR, trackId = INDY }: Drive) {
  const saved = await db.$count(laps);
  let previous = 0;
  let start = from * 1_000;
  for (let index = 0; index <= lapTimes.length; index++) {
    const lapTime = lapTimes[index] ?? 90;
    const samples = index === lapTimes.length ? [0] : Array.from({ length: 31 }, (_, step) => (step / 30) * lapTime);
    for (const currentLap of samples) {
      const packet = structuredClone(template);
      packet.carId = carId;
      packet.trackId = trackId;
      packet.IsRaceOn = 1;
      packet.LapNumber = from + index;
      packet.CurrentLap = currentLap;
      packet.LastLap = previous;
      packet.CurrentRaceTime = start + currentLap;
      packet.DistanceTraveled = (from + index - 1) * 4_000 + (currentLap / lapTime) * 4_000;
      packet.acc = { ...packet.acc!, isValidLap: true, pitStatus: "out", acEvo: { ...packet.acc!.acEvo!, sessionType } };
      await pipeline.processPacket(packet);
    }
    previous = lapTime;
    start += lapTime;
  }
  const deadline = performance.now() + 5_000;
  while (await db.$count(laps) < saved + lapTimes.length) {
    if (performance.now() > deadline) throw new Error("The driven laps were not saved");
    await Bun.sleep(5);
  }
}

/** Stands at the start of `lapNumber`, where `drive` left the car, and reports each pit state for its number of packets. */
async function stand(lapNumber: number, previousLap: number, ...states: [pitStatus: string, packets: number][]) {
  for (const [pitStatus, packets] of states) {
    for (let count = 0; count < packets; count++) {
      const packet = structuredClone(template);
      packet.carId = CAR;
      packet.trackId = INDY;
      packet.IsRaceOn = 1;
      packet.LapNumber = lapNumber;
      packet.CurrentLap = 0;
      packet.LastLap = previousLap;
      packet.DistanceTraveled = (lapNumber - 1) * 4_000;
      packet.acc = { ...packet.acc!, isValidLap: true, pitStatus, acEvo: { ...packet.acc!.acEvo!, sessionType: "practice" } };
      await pipeline.processPacket(packet);
    }
  }
}
const pitStop: [string, number][] = [["pit_lane", STABLE_PIT_PACKETS], ["in_pit", STABLE_PIT_PACKETS], ["out", STABLE_PIT_PACKETS]];

async function recordingRun(targetLaps: number) {
  const { id, v1 } = await experiment();
  pipeline = gameStarts();
  const run = await postRun(`/api/experiments/${id}/runs`, { targetLaps });
  return postRun(`/api/experiments/runs/${run.id}/confirm-setup`, { versionId: v1 });
}
const drivenOutings = async () => (await db.select({ lapTime: laps.lapTime, outing: laps.experimentOuting }).from(laps).orderBy(laps.id)).map((lap) => [lap.lapTime, lap.outing]);

const post = (path: string, body?: unknown) => app.request(path, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body ?? {}),
});
async function postRun(path: string, body?: unknown): Promise<ExperimentRunView> {
  const response = await post(path, body);
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return ((await response.json()) as { run: ExperimentRunView }).run;
}
const openRun = async () => ((await (await app.request("/api/experiments/run")).json()) as { run: ExperimentRunView | null }).run;

async function experiment() {
  const id = await createExperiment({ gameId: "ac-evo", name: "Pipeline", carId: CAR, trackId: INDY });
  experimentIds.push(id);
  return { id, v1: await version(id, 1) };
}
async function version(experimentId: number, number: number, parentVersionId: number | null = null) {
  const id = await createExperimentVersion({ experimentId, version: number, label: `v${number}`, setupPath: `/setups/v${number}.carsetup`, parentVersionId, kind: "setup" });
  await setSessionHead(experimentId, id);
  return id;
}

beforeAll(async () => {
  registerExperimentRunComparator();
  template = readAcEvoPackets(FIXTURE).packets.find((packet) => packet.LapNumber === 2 && packet.CurrentLap > 40 && packet.acc?.acEvo != null)!;
  stopEvents = onExperimentRunEvent((event) => events.push(event));
});

afterEach(async () => {
  const open = await openRun();
  if (open) await postRun(`/api/experiments/runs/${open.id}/end`);
  await liveGameLost();
  await db.delete(laps);
  await db.delete(sessions);
  if (experimentIds.length) await db.delete(experiments).where(inArray(experiments.id, experimentIds.splice(0)));
  events = [];
});

afterAll(() => {
  stopEvents();
  stopMaintenanceTasks();
});

describe("experiment runs through the live pipeline (AC Evo)", () => {
  test("E8, E10, E11: laps before confirming stay unassigned, later laps count, and three give a verdict", async () => {
    const { id, v1 } = await experiment();
    pipeline = gameStarts();
    let run = await postRun(`/api/experiments/${id}/runs`, { targetLaps: 3 });
    expect(run.state).toBe("waiting-setup");

    await drive({ laps: [95, 91] });
    run = (await openRun())!;
    expect(run.cleanLaps).toBe(0);
    expect(run.unassignedLapIds.length).toBeGreaterThan(0);

    await postRun(`/api/experiments/runs/${run.id}/confirm-setup`, { versionId: v1 });
    expect((await openRun())!.cleanLaps).toBe(0);
    run = await postRun(`/api/experiments/runs/${run.id}/assign-laps`, { versionId: v1, lapIds: [run.unassignedLapIds.at(-1)!] });
    expect(run.cleanLaps).toBe(1);

    await drive({ from: 3, laps: [90, 90.5] });
    run = (await openRun())!;
    expect(run.cleanLaps).toBe(3);
    expect(events.filter((event) => event.kind === "target-reached")).toHaveLength(1);
    expect(lastEventRun()?.cleanLaps).toBe(run.cleanLaps);
    await postRun(`/api/experiments/runs/${run.id}/end`);

    const v2 = await version(id, 2, v1);
    run = await postRun(`/api/experiments/${id}/runs`, { targetLaps: 3 });
    await postRun(`/api/experiments/runs/${run.id}/confirm-setup`, { versionId: v2 });
    await drive({ from: 6, laps: [88, 88.2, 88.1] });
    run = await postRun(`/api/experiments/runs/${run.id}/end`);
    expect(run.cleanLaps).toBe(3);
    expect(run.verdict).toBe("faster");
  });

  test("a lap is saved once when its run cannot be updated, and still counts afterwards", async () => {
    const { id, v1 } = await experiment();
    const adapter = new RealDbAdapter({ notifyDriverProfile: false });
    pipeline = gameStarts(adapter);
    const run = await postRun(`/api/experiments/${id}/runs`, { targetLaps: 3 });
    await postRun(`/api/experiments/runs/${run.id}/confirm-setup`, { versionId: v1 });
    await withDatabaseWrite(() => db.run(sql`CREATE TRIGGER fail_run_update BEFORE UPDATE OF last_lap_id ON experiment_runs BEGIN SELECT json('unreadable'); END`));
    try {
      await drive({ from: 2, laps: [90] });
      const { id: sessionId } = (await db.select({ id: sessions.id }).from(sessions).get())!;
      await adapter.drainLapWrites(sessionId);
      expect(await db.$count(laps)).toBe(1);
    } finally {
      await withDatabaseWrite(() => db.run(sql`DROP TRIGGER fail_run_update`));
    }
    await drive({ from: 3, laps: [90.2] });
    expect((await openRun())!.cleanLaps).toBe(2);
  });

  test("E10: ending at two clean laps gives no faster or slower verdict", async () => {
    const { id, v1 } = await experiment();
    const v2 = await version(id, 2, v1);
    pipeline = gameStarts();
    let run = await postRun(`/api/experiments/${id}/runs`, { targetLaps: 3 });
    await postRun(`/api/experiments/runs/${run.id}/confirm-setup`, { versionId: v2 });
    await drive({ from: 2, laps: [90, 90.2] });
    run = await postRun(`/api/experiments/runs/${run.id}/end`);
    expect(run.cleanLaps).toBe(2);
    expect(run.verdict).toBe("not-enough-data");
  });

  test("E10: race laps are left out, and an unknown session asks first", async () => {
    const { id, v1 } = await experiment();
    pipeline = gameStarts();
    let run = await postRun(`/api/experiments/${id}/runs`);
    await postRun(`/api/experiments/runs/${run.id}/confirm-setup`, { versionId: v1 });
    await drive({ from: 2, laps: [90, 90.2], sessionType: "race" });
    run = (await openRun())!;
    expect([run.cleanLaps, run.lastLap?.reason]).toEqual([0, "session-type"]);
    await postRun(`/api/experiments/runs/${run.id}/end`);

    await liveGameLost();
    pipeline = gameStarts();
    await drive({ from: 2, laps: [], sessionType: "unknown" });
    const refused = await post(`/api/experiments/${id}/runs`);
    expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([409, "session-type-unknown"]);
    run = await postRun(`/api/experiments/${id}/runs`, { allowUnknownSession: true });
    await postRun(`/api/experiments/runs/${run.id}/confirm-setup`, { versionId: v1 });
    await drive({ from: 2, laps: [90, 90.2], sessionType: "unknown" });
    expect((await openRun())!.cleanLaps).toBeGreaterThan(0);
  });

  test.each([["layout", CAR, GP], ["car", "Ferrari 296 GT3", INDY]])("E6: another %s ends the run and no lap joins", async (_, carId, trackId) => {
    const { id, v1 } = await experiment();
    pipeline = gameStarts();
    const run = await postRun(`/api/experiments/${id}/runs`);
    await postRun(`/api/experiments/runs/${run.id}/confirm-setup`, { versionId: v1 });
    await drive({ from: 2, laps: [90, 90.2], carId, trackId });
    expect(await openRun()).toBeNull();
    expect(lastEventRun()?.endReason).toBe("identity-changed");
    expect(await db.select().from(laps).where(eq(laps.experimentId, id))).toHaveLength(0);
  });

  test("E7: a restarted server pauses the run, matching identity resumes it with the same laps", async () => {
    const { id, v1 } = await experiment();
    pipeline = gameStarts();
    let run = await postRun(`/api/experiments/${id}/runs`, { targetLaps: 5 });
    await postRun(`/api/experiments/runs/${run.id}/confirm-setup`, { versionId: v1 });
    await drive({ from: 2, laps: [90, 90.2] });
    const before = (await openRun())!.cleanLaps;
    expect(before).toBeGreaterThan(0);

    await pauseOpenRunOnStartup();
    expect((await openRun())!.pauseReason).toBe("restarted");
    pipeline = gameStarts();
    await drive({ from: 2, laps: [], trackId: "" });
    run = (await openRun())!;
    expect([run.state, run.pauseReason]).toEqual(["paused", "identity-unknown"]);
    pipeline = gameStarts();
    await drive({ from: 2, laps: [90, 90.2] });
    run = (await openRun())!;
    expect(run.state).toBe("recording");
    expect(run.cleanLaps).toBeGreaterThan(before);
  });

  test("E8: changing HEAD asks for the new setup and keeps the old laps on the old version", async () => {
    const { id, v1 } = await experiment();
    pipeline = gameStarts();
    let run = await postRun(`/api/experiments/${id}/runs`, { targetLaps: 5 });
    await postRun(`/api/experiments/runs/${run.id}/confirm-setup`, { versionId: v1 });
    await drive({ from: 2, laps: [90, 90.2] });
    const v2 = await version(id, 2, v1);
    run = (await openRun())!;
    expect([run.state, run.version?.id, run.cleanLaps]).toEqual(["waiting-setup", v2, 0]);
    const late = await post(`/api/experiments/runs/${run.id}/confirm-setup`, { versionId: v1 });
    expect([late.status, ((await late.json()) as { code: string }).code]).toEqual([409, "version-changed"]);
    expect((await db.select().from(laps).where(eq(laps.experimentVersionId, v1))).length).toBeGreaterThan(0);
  });

  test("two pit stops number the laps 1, 2 and 3, and the run stays open past its target", async () => {
    await recordingRun(3);
    await drive({ from: 2, laps: [90, 90.2] });
    await stand(4, 90.2, ...pitStop);
    await drive({ from: 4, laps: [91, 91.2] });
    await stand(6, 91.2, ...pitStop);
    await drive({ from: 6, laps: [92, 92.2] });

    expect(await drivenOutings()).toEqual([[90, 1], [90.2, 1], [91, 2], [91.2, 2], [92, 3], [92.2, 3]]);
    const run = (await openRun())!;
    expect(run).toMatchObject({ state: "recording", outing: 3, inPits: false });
    expect(run.cleanLaps).toBeGreaterThan(run.targetLaps);
    expect(run.outings.map(({ number, lapCount }) => [number, lapCount])).toEqual([[1, 2], [2, 2], [3, 2]]);
  });

  test("pit exits without a lap and a flickering pit signal start no outing", async () => {
    await recordingRun(5);
    await stand(2, 0, ...pitStop, ...pitStop);
    expect((await openRun())!.outing).toBe(1);

    await drive({ from: 2, laps: [90, 90.2] });
    await stand(4, 90.2, ["pit_lane", STABLE_PIT_PACKETS - 1], ["out", 1], ["pit_lane", STABLE_PIT_PACKETS - 1], ["out", STABLE_PIT_PACKETS]);
    expect(await openRun()).toMatchObject({ outing: 1, inPits: false });
  });

  test("the same session after a lost connection keeps the outing, a new session starts the next one", async () => {
    await recordingRun(5);
    await drive({ from: 2, laps: [90, 90.2] });
    await liveGameLost();
    expect(await openRun()).toMatchObject({ state: "paused", inPits: null });
    pipeline = gameStarts();
    await drive({ from: 4, laps: [91] });
    expect((await openRun())!.outing).toBe(1);

    await liveGameLost();
    pipeline = gameStarts();
    await drive({ from: 1, laps: [92, 92.2] });
    expect(await drivenOutings()).toEqual([[90, 1], [90.2, 1], [91, 1], [92, 2], [92.2, 2]]);
  });
});
