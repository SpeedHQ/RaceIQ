import { expect, test } from "bun:test";
import { db } from "@raceiq/db";
import { laps, sessions, timeAttackRuns } from "@raceiq/db/schema";
import { and, eq, gt } from "drizzle-orm";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import { deleteSession, getSessions } from "@raceiq/backend-core/db/session-queries";
import { getDashboard } from "@raceiq/backend-core/db/dashboard-queries";
import { getLaps } from "@raceiq/backend-core/db/lap-read-queries";
import type { GameId } from "@raceiq/shared/games/ids";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { drainSessionRecorderWrites } from "@raceiq/backend-core/telemetry/live-pipeline";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { AcEvoSharedMemoryReader } from "@raceiq/game-ac-evo/shared-memory";
import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import { ReplayedKunosMemoryReader } from "@raceiq/test-support/recordings/replayed-kunos-memory-reader";
import { materializeRawFixture } from "@raceiq/test-support/data/materialize-recording-fixtures";
import type { TimeAttackRouteResponse, TimeAttackRoutesResponse } from "@raceiq/tracks-catalogue/contracts";
import { initServerGameAdapters } from "../../src/games/init";
import app from "../../src/routes/index";

/**
 * Real AC EVO 0.10 Eifel Free Roam raw capture (`ac-evo-eifel-time-attack-2026-12-10` fixture, restored to the
 * git-ignored `artifacts/.raw`). The replay keeps every 6th frame of the relevant window: free driving, a restarted
 * attempt at Meuspath–Nürburg Bergauf, then a finished run (123.545 s, one car reset) through `Idle`.
 */
const FIXTURE = "packages/test-fixtures/artifacts/sessions/ac-evo-eifel-time-attack-2026-12-10/fixture.json";
const REPLAY_START_FRAME = 33_300;
const REPLAY_END_FRAME = 52_729;
const FRAME_STRIDE = 6;
const EIFEL = JSON.stringify(["Eifel", "Freeroam"]);
registerDriverProfileLapNotifier(() => {});

test("AC Evo free-roam Time Attack runs are recorded as laps with their route and splits", async () => {
  initServerGameAdapters();
  const baseline = Math.max(0, ...(await db.select({ id: sessions.id }).from(sessions).all()).map(row => row.id));
  let finishedLapId = -1;
  const rawDump = await materializeRawFixture(FIXTURE);
  const memoryReader = new ReplayedKunosMemoryReader(
    readKunosFrames(rawDump).slice(REPLAY_START_FRAME, REPLAY_END_FRAME).filter((_, index) => index % FRAME_STRIDE === 0),
  );
  const source = new AcEvoSharedMemoryReader({ ports: backendGameHostPorts, memoryReader, enableMetrics: false });
  const liveRoutes: (string | null)[] = [];
  const publishTelemetry = wsManager.publishTelemetry;
  wsManager.publishTelemetry = function (projection) {
    const route = projection.frame?.context.runRoute;
    const label = route ? `${route.mapName} · ${route.routeName}` : null;
    if (liveRoutes.at(-1) !== label) liveRoutes.push(label);
    publishTelemetry.call(this, projection);
  };
  try {
    source.start();
    await memoryReader.exhausted;
    await source.stop();
    await drainSessionRecorderWrites();
    await backendGameHostPorts.ingest.finalizeActiveSession("ac-evo");

    // The live header names the route only while a run is under way: the restarted attempt and the finished run.
    expect(liveRoutes.filter(label => label !== null)).toEqual(["Eifel · Meuspath–Nürburg Bergauf", "Eifel · Meuspath–Nürburg Bergauf"]);
    expect(liveRoutes[0]).toBeNull();
    expect(liveRoutes.at(-1)).toBeNull();

    // Free driving opened nothing; the first attempt opened the one free-roam session.
    const recorded = await db.select().from(sessions).where(and(eq(sessions.gameId, "ac-evo"), gt(sessions.id, baseline))).all();
    expect(recorded.map(session => session.trackId)).toEqual([EIFEL]);
    const sessionLaps = await db.select().from(laps).where(eq(laps.sessionId, recorded[0]!.id)).orderBy(laps.lapNumber).all();
    // The restarted attempt is aborted; the finished run is complete but its car reset invalidates it.
    expect(sessionLaps.map(lap => [lap.isValid, lap.invalidReason])).toEqual([[false, "car reset"], [false, "car reset"]]);
    const finished = sessionLaps[1]!;
    finishedLapId = finished.id;
    expect(finished.lapTime).toBeCloseTo(123.545, 3);

    const [run] = await db.select().from(timeAttackRuns).where(eq(timeAttackRuns.lapId, finished.id)).all();
    expect(run).toMatchObject({ map: "eifel", routeId: "ta_meuspath_nurburg_uphill" });
    // The aborted attempt is no run.
    expect(await db.select().from(timeAttackRuns).where(eq(timeAttackRuns.lapId, sessionLaps[0]!.id)).all()).toHaveLength(0);
    const splits: (number | null)[] = JSON.parse(run!.splitsMs);
    expect(splits).toHaveLength(11);
    expect(splits.every((split, index) => split !== null && split > (splits[index - 1] ?? 0) && split < 123_545)).toBe(true);

    const list: TimeAttackRoutesResponse = await (await app.request("/api/ac-evo/free-roam/eifel/routes/time-attack")).json();
    expect(list.routes).toHaveLength(11);
    const route = list.routes.find(entry => entry.id === "ta_meuspath_nurburg_uphill");
    // The invalid run counts as a run but never as the route's best.
    expect(route).toMatchObject({ name: "Meuspath–Nürburg Bergauf", checkpointCount: 11, runCount: 1, best: null });

    // The catalogue's free-roam card counts saved runs on the map: the finished run, never the aborted attempt.
    const catalogue: { category?: string; lapCount: number }[] = await (await app.request("/api/tracks?gameId=ac-evo")).json();
    const eifelRuns = await db.select().from(timeAttackRuns).where(eq(timeAttackRuns.map, "eifel")).all();
    expect(eifelRuns.map(row => row.lapId)).toContain(finished.id);
    expect(catalogue.find(track => track.category === "free-roam")?.lapCount).toBe(eifelRuns.length);

    // Home's recent list shows the run itself, labelled with its route and activity, instead of the free-roam visit.
    const now = Date.now();
    const dashboard = await getDashboard({ from: new Date(now - 86_400_000).toISOString(), to: new Date(now + 86_400_000).toISOString(), gameId: "ac-evo" as GameId });
    const recent = dashboard.recentSessions.filter(entry => entry.id === recorded[0]!.id);
    expect(recent).toEqual([expect.objectContaining({
      lapCount: 1, bestLapSeconds: null,
      run: { kind: "time-attack", map: "eifel", routeId: "ta_meuspath_nurburg_uphill", routeName: "Meuspath–Nürburg Bergauf", lapId: finished.id, lapTime: expect.closeTo(123.545, 3), isValid: false,
        sectorTimes: expect.any(Array), distanceM: expect.any(Number) },
    })]);
    expect(recent[0]!.run!.sectorTimes).toHaveLength(3);
    expect(recent[0]!.run!.sectorTimes.every(time => time > 0)).toBe(true);
    expect(recent[0]!.run!.distanceM).toBeGreaterThan(0);
    // Track time distribution names the route, not the free-roam world.
    expect(dashboard.trackDistribution.topFive.some(entry => entry.route?.routeId === "ta_meuspath_nurburg_uphill")).toBe(true);
    expect(dashboard.latestRecapSessionId).toBe(recorded[0]!.id);

    // The Sessions page reads each lap's run and each free-roam visit's flag.
    const lapList = await getLaps("ac-evo" as GameId, 1_000);
    expect(lapList.find(lap => lap.id === finished.id)?.freeRoamRun).toMatchObject({ kind: "time-attack", map: "eifel", routeId: "ta_meuspath_nurburg_uphill", routeName: "Meuspath–Nürburg Bergauf" });
    expect(lapList.find(lap => lap.id === sessionLaps[0]!.id)?.freeRoamRun).toBeUndefined();
    expect((await getSessions("ac-evo" as GameId)).find(session => session.id === recorded[0]!.id)?.freeRoam).toBe(true);

    const detail: TimeAttackRouteResponse = await (await app.request("/api/ac-evo/free-roam/eifel/routes/time-attack/ta_meuspath_nurburg_uphill")).json();
    expect(detail.route.gates).toHaveLength(13);
    // The road-following path runs about 4 km, start to finish; one leg per gate after the start, summing to it.
    expect(detail.route.lengthM).toBeGreaterThan(3_800);
    expect(detail.route.lengthM).toBeLessThan(4_300);
    expect(detail.route.legs).toHaveLength(12);
    expect(detail.route.legs.reduce((sum, leg) => sum + leg.distanceM, 0)).toBeLessThanOrEqual(detail.route.lengthM + 1);
    expect(detail.route.segments.at(-1)!.endM).toBeCloseTo(detail.route.lengthM);
    // The route serves its runs as track laps; the sectors, timed checkpoint to checkpoint, add up to the run.
    expect(detail.laps).toEqual([expect.objectContaining({ lapId: finished.id, sessionId: recorded[0]!.id, lapTime: 123.545, isValid: false, invalidReason: "car reset" })]);
    const sectorTimes = detail.laps[0]!.sectorTimes!;
    expect(sectorTimes).toHaveLength(3);
    expect(sectorTimes.every(time => time > 0)).toBe(true);
    expect(sectorTimes.reduce((sum, time) => sum + time, 0)).toBeCloseTo(123.545, 3);
    expect(sectorTimes[0]).toBeCloseTo(splits[detail.route.sectors[0]!.toGate - 1]! / 1000, 3);

    expect((await app.request("/api/ac-evo/free-roam/eifel/routes/time-attack/ta_nowhere")).status).toBe(404);
    expect((await app.request("/api/ac-evo/free-roam/atlantis/routes/time-attack")).status).toBe(404);
    expect((await app.request("/api/ac-evo/free-roam/eifel/routes/drift")).status).toBe(404);

    // Sprint races are their own routes, apart from Time Attack, and carry no recorded runs.
    const sprintRaces: TimeAttackRoutesResponse = await (await app.request("/api/ac-evo/free-roam/eifel/routes/sprint-race")).json();
    expect(sprintRaces.routes.map(entry => entry.id).sort()).toEqual(["sr_adenau", "sr_meuspath_adenau", "sr_nurburg", "sr_nurburg_barweiler", "sr_welcherath_meuspath", "sr_wirft_adenau"]);
    expect(sprintRaces.routes.every(entry => entry.runCount === 0 && entry.best === null)).toBe(true);
    const sprint: TimeAttackRouteResponse = await (await app.request("/api/ac-evo/free-roam/eifel/routes/sprint-race/sr_adenau")).json();
    expect(sprint.laps).toEqual([]);
    expect(sprint.route.name).toBe("Adenau Rennen");
    expect((await app.request("/api/ac-evo/free-roam/eifel/routes/sprint-race/ta_meuspath_nurburg_uphill")).status).toBe(404);
  } finally {
    wsManager.publishTelemetry = publishTelemetry;
    await source.stop();
    for (const session of await db.select().from(sessions).where(and(eq(sessions.gameId, "ac-evo"), gt(sessions.id, baseline))).all()) {
      await deleteSession(session.id);
    }
  }
  // Deleting the run's session removes the run.
  expect(await db.select().from(timeAttackRuns).where(eq(timeAttackRuns.lapId, finishedLapId)).all()).toHaveLength(0);
}, 120_000);
