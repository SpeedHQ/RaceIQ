import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { asc, eq } from "drizzle-orm";
import * as lapReads from "@raceiq/backend-core/db/lap-read-queries";
import { deleteLap, updateLapValidity } from "@raceiq/backend-core/db/lap-mutation-queries";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { db } from "@raceiq/db";
import { lapMetrics, laps, sessions } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import type { DriverCornerAnalysis } from "@raceiq/shared/racing/driver-profile/corners";
import { initServerGameAdapters } from "../../../src/games/init";
import { build, buildStatus, cornerRequest, CORNER_TRACK, DAY_MS, deleteStore, drivenLap, GAME, simpleLap, startBuild, storeFiles, useCornerStore } from "../../support/driver-profile/corner-store";
import type { RecordedFmLap } from "../../support/driver-profile/fm-recording";

initGameAdapters();
initServerGameAdapters();

const store = useCornerStore();
beforeEach(() => store.reset());
afterEach(() => store.cleanUp());

const NOW = new Date("2026-06-01T12:00:00.000Z");
const before = (days: number, from = NOW) => new Date(from.getTime() - days * DAY_MS);
const FRAME_S = 1 / 30;

interface WindowLaps {
  t1Frames: number[];
  t2Frames: number[];
  speeds: number[];
  brakeFrames: number[];
  throttleFrom: number[];
  rampFrames: number;
  steer: number[];
}

const windowLaps = ({ t1Frames, t2Frames, speeds, brakeFrames, throttleFrom, rampFrames, steer }: WindowLaps) => t1Frames.map((frames, lap) => drivenLap([
  { frames, speed: speeds[lap] },
  { frames: t2Frames[lap]! },
  { frames: 20, brakeFrames: brakeFrames[lap], throttleFrom: throttleFrom[lap], fullThrottleFrom: throttleFrom[lap]! + rampFrames },
], steer[lap]));

const PREVIOUS: WindowLaps = {
  t1Frames: [20, 22, 24, 26, 28], t2Frames: [20, 21, 22, 23, 24], speeds: [18, 19, 20, 21, 22],
  brakeFrames: [2, 2, 2, 2, 2], throttleFrom: [4, 5, 6, 7, 8], rampFrames: 6, steer: [1, 3, 5, 7, 9],
};
const CURRENT: WindowLaps = {
  t1Frames: [20, 21, 22, 23, 24], t2Frames: [20, 24, 28, 32, 36], speeds: [20, 21, 22, 23, 24],
  brakeFrames: [4, 5, 6, 7, 8], throttleFrom: [10, 12, 14, 16, 18], rampFrames: 1, steer: [1, 2, 3, 4, 5],
};

/** Two sessions per window; the older one sits exactly on the window's first instant. */
async function recordHistory(): Promise<void> {
  await store.record(windowLaps(PREVIOUS), before(180));
  await store.record(windowLaps(PREVIOUS), before(100));
  await store.record(windowLaps(CURRENT), before(90));
  await store.record(windowLaps(CURRENT), before(10));
}

async function readAnalysis(): Promise<DriverCornerAnalysis> {
  const response = await cornerRequest("");
  expect(response.status).toBe(200);
  return await response.json() as DriverCornerAnalysis;
}

test("analysed sessions give the spreads, medians, order and coverage worked out by hand", async () => {
  const { corners } = store.install();
  await recordHistory();
  expect(await build()).toEqual({ state: "idle", eligibleSessions: 4, builtSessions: 4, run: { done: 4, total: 4, failed: 0 } });

  const analysis = await corners.analyse({ gameId: GAME, now: NOW });
  expect(analysis.windows.current).toEqual({ from: before(90).toISOString(), to: NOW.toISOString() });
  expect(analysis.coverage).toEqual({ eligibleLaps: 10, measuredLaps: 10 });
  expect(analysis.turns.map((turn) => [turn.cornerLabel, turn.cornerIndex, turn.passes, turn.sessions])).toEqual([["T2", 1, 10, 2], ["T1", 0, 10, 2], ["T3", 2, 10, 2]]);
  const [t2, t1, t3] = analysis.turns as [DriverCornerAnalysis["turns"][number], DriverCornerAnalysis["turns"][number], DriverCornerAnalysis["turns"][number]];

  expect(t2.timeSpreadS.current).toBeCloseTo(8 * FRAME_S, 2);
  expect(t2.timeSpreadS.previous).toBeCloseTo(2 * FRAME_S, 2);
  expect(t1.timeSpreadS.current).toBeCloseTo(2 * FRAME_S, 2);
  expect(t1.timeSpreadS.previous).toBeCloseTo(4 * FRAME_S, 2);
  expect(t1.minSpeedMps).toEqual({ current: 22, previous: 20 });
  expect(t1.minSpeedSpreadMps).toEqual({ current: 2, previous: 2 });
  expect(t1.minSpeedTrendMpsPer30d).toBeCloseTo((180 / 14_500) * 30, 5);
  expect(t1.brakeReleaseSpreadM).toEqual({ current: null, previous: null });

  expect(t3.timeSpreadS.current).toBeCloseTo(0, 2);
  expect(t3.minSpeedSpreadMps).toEqual({ current: 0, previous: 0 });
  expect(t3.brakeReleaseSpreadM).toEqual({ current: 10, previous: 0 });
  expect(t3.throttlePickupSpreadM).toEqual({ current: 20, previous: 10 });

  const { summary } = analysis;
  expect(summary.turnsMeasured).toBe(3);
  expect(summary.timeSpreadS.current).toBeCloseTo(2 * FRAME_S, 2);
  expect(summary.timeSpreadS.previous).toBeCloseTo(2 * FRAME_S, 2);
  expect(summary.throttleRampS.current).toBeCloseTo(FRAME_S, 2);
  expect(summary.throttleRampS.previous).toBeCloseTo(6 * FRAME_S, 2);
  expect(summary.steeringSpreadPerS.current).toBeCloseTo((20 * 2) / 127, 3);
  expect(summary.steeringSpreadPerS.previous).toBeCloseTo((20 * 4) / 127, 3);
});

test("a deleted store is rebuilt to the same answer without touching laps, sessions or recordings", async () => {
  const { corners } = store.install();
  await recordHistory();
  const snapshot = async () => ({
    laps: await db.select().from(laps).orderBy(asc(laps.id)).all(),
    sessions: await db.select().from(sessions).orderBy(asc(sessions.id)).all(),
    metrics: await db.select().from(lapMetrics).orderBy(asc(lapMetrics.lapId)).all(),
    recordings: (await db.select({ rawFile: sessions.rawFile }).from(sessions).where(eq(sessions.gameId, GAME)).all())
      .map(({ rawFile }) => createHash("sha256").update(readFileSync(rawFile!)).digest("hex")),
  });
  const untouched = await snapshot();
  await build();
  const first = await corners.analyse({ gameId: GAME, now: NOW });
  expect(first.turns).toHaveLength(3);

  deleteStore();
  expect((await corners.analyse({ gameId: GAME, now: NOW })).turns).toEqual([]);
  expect(await build()).toMatchObject({ builtSessions: 4, run: { done: 4, total: 4 } });
  expect(await corners.analyse({ gameId: GAME, now: NOW })).toEqual(first);
  expect(await snapshot()).toEqual(untouched);
  expect(readdirSync(resolveDataDir(), { recursive: true }).filter((name) => String(name).endsWith(".duckdb"))).toEqual([]);
});

test("laps stop counting as soon as they are invalidated, deleted, reassigned or belong to another game", async () => {
  store.install();
  const now = new Date();
  const first = await store.record([20, 21, 22, 23].map(simpleLap), before(5, now));
  const second = await store.record([20, 21, 22, 23].map(simpleLap), before(6, now));
  const third = await store.record([20, 21, 22, 23].map(simpleLap), before(7, now));
  await build();
  const passes = async () => {
    const { coverage, turns } = await readAnalysis();
    return { eligible: coverage.eligibleLaps, measured: coverage.measuredLaps, passes: turns[0]?.passes ?? 0, sessions: turns[0]?.sessions ?? 0 };
  };
  expect(await passes()).toEqual({ eligible: 12, measured: 12, passes: 12, sessions: 3 });

  await updateLapValidity(first.lapIds[0]!, false, "off track");
  expect(await passes()).toEqual({ eligible: 11, measured: 11, passes: 11, sessions: 3 });
  expect(await buildStatus()).toMatchObject({ eligibleSessions: 3, builtSessions: 3 });

  await db.update(sessions).set({ ownership: "others" }).where(eq(sessions.id, second.sessionId)).run();
  expect(await passes()).toEqual({ eligible: 7, measured: 7, passes: 7, sessions: 2 });

  await db.update(sessions).set({ gameId: "acc" }).where(eq(sessions.id, third.sessionId)).run();
  expect(await passes()).toMatchObject({ eligible: 3, measured: 3 });

  await deleteLap(first.lapIds[1]!);
  const deleted = await passes();
  expect(deleted.eligible).toBe(2);
  expect(deleted.measured).toBeLessThanOrEqual(2);
});

test("reading the analysis decodes no telemetry, starts no build and calls no model", async () => {
  const { jobs } = store.install();
  const now = new Date();
  await store.record([20, 21, 22, 23, 24].map(simpleLap), before(5, now));
  await store.record([20, 21, 22, 23, 24].map(simpleLap), before(20, now));
  await build();
  const decoded = jobs.length;
  const spies = [spyOn(lapReads, "getLapById"), spyOn(lapReads, "getLapsByIds"), spyOn(globalThis, "fetch")];
  for (const spy of spies) spy.mockImplementation((() => { throw new Error("reading the analysis must not decode telemetry or call a model"); }) as never);
  try {
    expect((await readAnalysis()).turns).toMatchObject([{ cornerLabel: "T1", trackId: CORNER_TRACK, carId: "1", passes: 10, minSpeedMps: { current: 22, previous: null } }]);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  expect(jobs).toHaveLength(decoded);
});

test("a turn is measured from five passes over two sessions, not from fewer", async () => {
  store.install();
  const now = new Date();
  const oneSession = await store.record([20, 21, 22, 23, 24].map(simpleLap), before(5, now));
  await build();
  expect(await readAnalysis()).toMatchObject({ coverage: { eligibleLaps: 5, measuredLaps: 5 }, summary: { turnsMeasured: 0, timeSpreadS: { current: null } }, turns: [] });

  await deleteSession(oneSession.sessionId);
  await store.record([20, 21].map(simpleLap), before(6, now));
  await store.record([22, 23].map(simpleLap), before(7, now));
  await build();
  expect((await readAnalysis()).turns).toEqual([]);

  await store.record([24].map(simpleLap), before(8, now));
  await build();
  expect((await readAnalysis()).turns).toMatchObject([{ passes: 5, sessions: 3 }]);
});

/** A lap whose frames inside the first turn sit at `offsets` metres from its start. */
const passLap = (offsets: readonly number[]): RecordedFmLap => {
  const distances = [...Array.from({ length: 20 }, (_, index) => index * 5), ...offsets.map((offset) => 100 + offset), ...Array.from({ length: 10 }, (_, index) => 200 + index * 5)];
  return { frames: distances.length, coastFrames: 0, frame: (index) => ({ distance: distances[index] }) };
};
const fullPass = (frames: number) => passLap(Array.from({ length: frames }, (_, index) => (index * 100) / frames));

test("a pass with too few frames or that covers only part of the turn is left out", async () => {
  store.install();
  const now = new Date();
  const fourFrames = passLap([0, 33, 66, 95]);
  const halfTheTurn = passLap([0, 5, 10, 15, 20, 25, 30, 35, 40, 45]);
  await store.record([fullPass(20), fullPass(21), fullPass(22), fourFrames], before(5, now));
  await store.record([fullPass(23), fullPass(24), fullPass(25), halfTheTurn], before(6, now));
  await build();
  const { coverage, turns } = await readAnalysis();
  expect(coverage).toEqual({ eligibleLaps: 8, measuredLaps: 6 });
  expect(turns).toMatchObject([{ cornerLabel: "T1", passes: 6, sessions: 2 }]);
  expect(turns[0]!.timeSpreadS.current).toBeCloseTo(2.5 * FRAME_S, 2);
});

test("a game without laps answers with nothing measured and no store", async () => {
  store.install();
  expect(await buildStatus()).toEqual({ state: "idle", eligibleSessions: 0, builtSessions: 0, run: { done: 0, total: 0, failed: 0 } });
  expect(await readAnalysis()).toMatchObject({
    version: 1, gameId: GAME, coverage: { eligibleLaps: 0, measuredLaps: 0 }, turns: [],
    summary: { turnsMeasured: 0, timeSpreadS: { current: null, previous: null }, throttleRampS: { current: null, previous: null }, steeringSpreadPerS: { current: null, previous: null } },
  });
  expect(storeFiles()).toEqual([]);
});

test("laps on a track without corners are eligible but not measured", async () => {
  store.install();
  const now = new Date();
  for (const days of [5, 6]) await store.record([20, 21, 22].map(simpleLap), before(days, now), "990119");
  expect(await build()).toMatchObject({ state: "idle", eligibleSessions: 2, builtSessions: 2 });
  expect(await readAnalysis()).toMatchObject({ coverage: { eligibleLaps: 6, measuredLaps: 0 }, turns: [] });
});

test("requests without a known game or with an unknown mode are rejected", async () => {
  store.install();
  for (const gameId of [null, "nope"]) {
    for (const response of [await cornerRequest("", {}, gameId), await cornerRequest("/build", {}, gameId), await startBuild("missing", gameId)]) {
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Missing or unknown X-Game-Id header" });
    }
  }
  expect((await startBuild("everything")).status).toBe(400);
});
