import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Worker } from "node:worker_threads";
import { eq } from "drizzle-orm";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { saveCorners } from "@raceiq/backend-core/db/track-queries";
import { registerActiveSessionQuery } from "@raceiq/backend-core/session-capture/session-activity";
import { db } from "@raceiq/db";
import { sessions } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import type { DriverCornerAnalysis } from "@raceiq/shared/racing/driver-profile/corners";
import { initServerGameAdapters } from "../../../src/games/init";
import { driverRoutes } from "../../../src/routes/driver-routes";
import { build, buildStatus, cornerRequest, CORNER_TRACK, DAY_MS, GAME, simpleLap, startBuild, storeFiles, TURNS, useCornerStore } from "../../support/driver-profile/corner-store";

initGameAdapters();
initServerGameAdapters();

const store = useCornerStore();
beforeEach(() => store.reset());
afterEach(() => store.cleanUp());

const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);
const recordSession = (days: number, speeds = [20, 21, 22]) => store.record(speeds.map(simpleLap), daysAgo(days));
const sessionFile = (sessionId: number) => storeFiles().find((path) => basename(dirname(path)) === `session=${sessionId}` && !path.endsWith(".tmp"));
const temporaryFiles = () => storeFiles().filter((path) => path.endsWith(".tmp"));

async function analysis(): Promise<DriverCornerAnalysis> {
  const response = await cornerRequest("");
  expect(response.status).toBe(200);
  return await response.json() as DriverCornerAnalysis;
}

test("a second build decodes nothing, and one changed recording exports one session", async () => {
  const { jobs } = store.install();
  const changed = await recordSession(5);
  await recordSession(6);
  await build();
  expect(jobs).toHaveLength(2);
  const files = storeFiles();

  expect(await build()).toMatchObject({ state: "idle", builtSessions: 2, run: { done: 0, total: 0 } });
  expect(jobs).toHaveLength(2);
  expect(storeFiles()).toEqual(files);

  utimesSync(changed.rawFile, new Date(1_000_000), new Date(1_000_000));
  expect(await buildStatus()).toMatchObject({ eligibleSessions: 2, builtSessions: 1 });
  await build();
  expect(jobs.slice(2).map(({ lapIds }) => lapIds)).toEqual([changed.lapIds]);
  expect(storeFiles()).toHaveLength(2);

  await saveCorners(CORNER_TRACK, TURNS.slice(0, 2), GAME, false);
  expect(await buildStatus()).toMatchObject({ eligibleSessions: 2, builtSessions: 0 });
});

test("rebuild exports every session again", async () => {
  const { jobs } = store.install();
  await recordSession(5);
  await recordSession(6);
  await build();
  expect(await build("rebuild")).toEqual({ state: "idle", eligibleSessions: 2, builtSessions: 2, run: { done: 2, total: 2, failed: 0 } });
  expect(jobs).toHaveLength(4);
});

test("a build is refused while recording, pauses when one starts and finishes later", async () => {
  let recording = true;
  registerActiveSessionQuery(() => recording);
  const { jobs } = store.install({ afterJob: () => { recording = jobs.length === 1; } });
  for (const days of [5, 6, 7]) await recordSession(days);
  const refused = await startBuild();
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ code: "recording" });
  expect(jobs).toHaveLength(0);

  recording = false;
  expect(await build()).toEqual({ state: "paused", eligibleSessions: 3, builtSessions: 1, run: { done: 1, total: 3, failed: 0 } });
  expect(jobs).toHaveLength(1);

  recording = false;
  expect(await build()).toMatchObject({ state: "idle", builtSessions: 3, run: { done: 2, total: 2 } });
});

test("without the native library corners are unavailable and the overview still works", async () => {
  store.install({ createWorker: () => new Worker(new URL("../../support/driver-profile/broken-corner-worker.ts", import.meta.url)) });
  await recordSession(5);
  expect((await buildStatus()).state).toBe("idle");
  for (let attempt = 0; attempt < 2; attempt++) {
    const refused = await startBuild();
    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({ code: "analytics-unavailable" });
  }
  expect(await buildStatus()).toMatchObject({ state: "unavailable", eligibleSessions: 1, builtSessions: 0 });
  expect((await cornerRequest("")).status).toBe(503);
  expect((await driverRoutes.request("/api/drivers/profile/overview", { headers: { "X-Game-Id": GAME } })).status).toBe(200);
});

test("a status read while the first build finds no native library answers unavailable", async () => {
  const { corners } = store.install({ createWorker: () => new Worker(new URL("../../support/driver-profile/broken-corner-worker.ts", import.meta.url)) });
  await recordSession(5);
  const [first, second, status] = await Promise.allSettled([corners.start(GAME, "missing"), corners.start(GAME, "missing"), corners.status(GAME)]);
  for (const press of [first, second]) expect(press).toMatchObject({ status: "rejected", reason: { _tag: "CornerAnalyticsUnavailable" } });
  expect(status).toMatchObject({ status: "fulfilled", value: { state: "unavailable", eligibleSessions: 1, builtSessions: 0 } });
});

test.each([2, 3])("a session with capture layout %i counts only while its archive exists", async (captureLayoutVersion) => {
  store.install();
  const { sessionId, rawFile } = await recordSession(5);
  const storedAs = (capture: Partial<typeof sessions.$inferInsert>) => db.update(sessions).set(capture).where(eq(sessions.id, sessionId)).run();
  try {
    await storedAs({ captureLayoutVersion, captureManifestFile: rawFile, captureArchiveFile: rawFile });
    expect(await buildStatus()).toMatchObject({ eligibleSessions: 1 });
    await storedAs({ captureArchiveFile: `${rawFile}.missing` });
    expect(await buildStatus()).toMatchObject({ eligibleSessions: 0, builtSessions: 0 });
  } finally {
    await storedAs({ captureLayoutVersion: null, captureManifestFile: null, captureArchiveFile: null });
  }
});

test("missing, short and damaged data only costs the laps it affects", async () => {
  const { jobs } = store.install();
  const good = await recordSession(5);
  const damaged = await recordSession(6);
  const partly = await store.record([simpleLap(20), { frames: 10, coastFrames: 0 }, simpleLap(22)], daysAgo(7));
  const unusable = await store.record([{ frames: 10, coastFrames: 0 }], daysAgo(8));
  const missing = await recordSession(9);
  rmSync(missing.rawFile);

  expect(await build()).toMatchObject({ state: "idle", eligibleSessions: 4, builtSessions: 4, run: { failed: 0 } });
  expect(sessionFile(missing.sessionId)).toBeUndefined();
  expect(sessionFile(unusable.sessionId)).toEndWith(".empty");
  expect((await analysis()).coverage).toEqual({ eligibleLaps: 13, measuredLaps: 8 });

  const goodFile = sessionFile(good.sessionId)!;
  const leftover = join(dirname(goodFile), "stopped.tmp");
  const oldVersion = join(resolveDataDir(), "analytics", "corners-v0");
  writeFileSync(leftover, "half a file");
  mkdirSync(oldVersion);
  truncateSync(sessionFile(damaged.sessionId)!, 100);
  // Another lap makes the next answer read the files again instead of using the last one.
  await recordSession(10, [25]);
  expect((await analysis()).coverage).toEqual({ eligibleLaps: 14, measuredLaps: 5 });
  expect(sessionFile(damaged.sessionId)).toBeUndefined();
  expect(await buildStatus()).toMatchObject({ eligibleSessions: 5, builtSessions: 3 });

  rmSync(partly.rawFile);
  jobs.length = 0;
  expect(await build()).toMatchObject({ state: "idle", eligibleSessions: 4, builtSessions: 4 });
  expect(jobs).toHaveLength(2);
  expect(temporaryFiles()).toEqual([]);
  expect(sessionFile(partly.sessionId)).toBeUndefined();
  expect(() => mkdirSync(oldVersion)).not.toThrow();
});

test("a session deleted while it is exported leaves no file, and two presses run one build", async () => {
  let doomed = 0;
  const { jobs } = store.install({ afterJob: async () => { if (doomed) await deleteSession(doomed); doomed = 0; } });
  doomed = (await recordSession(5)).sessionId;
  const deleted = doomed;
  const kept = await recordSession(6);
  const responses = await Promise.all([startBuild(), startBuild()]);
  for (const response of responses) {
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ state: "building", run: { total: 2 } });
  }
  expect(await build()).toMatchObject({ eligibleSessions: 1, builtSessions: 1 });
  expect(jobs).toHaveLength(2);
  expect(sessionFile(deleted)).toBeUndefined();
  expect(sessionFile(kept.sessionId)).toBeDefined();
  expect(temporaryFiles()).toEqual([]);
});

test("a file that cannot be written fails only its session and leaves nothing behind", async () => {
  store.install();
  const blocked = await recordSession(5);
  const kept = await recordSession(6);
  await build();
  const target = sessionFile(blocked.sessionId)!;
  rmSync(target);
  mkdirSync(join(target, "in-the-way"), { recursive: true });
  rmSync(sessionFile(kept.sessionId)!);

  expect(await build()).toEqual({ state: "failed", eligibleSessions: 2, builtSessions: 1, run: { done: 2, total: 2, failed: 1 } });
  expect(sessionFile(kept.sessionId)).toBeDefined();
  expect(temporaryFiles()).toEqual([]);

  rmSync(target, { recursive: true });
  expect(await build()).toMatchObject({ state: "idle", builtSessions: 2, run: { done: 1, total: 1, failed: 0 } });
});
