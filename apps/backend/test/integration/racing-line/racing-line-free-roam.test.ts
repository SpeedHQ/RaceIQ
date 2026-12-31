import { afterAll, describe, expect, test } from "bun:test";
import { db } from "@raceiq/db";
import { timeAttackRuns } from "@raceiq/db/schema";
import { deleteLapOnly, insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { getLapById, getLapMetaById } from "@raceiq/backend-core/db/lap-read-queries";
import { racingLineBuildInputFromLaps, racingLineTrackKey, selectBasisLaps } from "@raceiq/backend-core/racing-line/build";
import { compareLapToCachedRacingLine } from "@raceiq/backend-core/racing-line/service";
import { RACING_LINE_ALGORITHM_VERSION } from "@raceiq/backend-core/racing-line/version";
import { racingLineRelativePath, writeRacingLineSvg } from "@raceiq/backend-core/racing-line/svg";
import { putRacingLineCache } from "@raceiq/db/racing-line-cache-queries";
import { solveRacingLine } from "@raceiq/backend-core/racing-line/solve";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { readRecordedTelemetry } from "@raceiq/game-servers/replay-packets";
import { attributeSessionToSelf } from "@raceiq/backend-core/test-support/self-attribution";

initGameAdapters();
initServerGameAdapters();

const FIXTURE = "packages/test-fixtures/artifacts/sessions/ac-evo-eifel-restart-2026-12-12.riqdump.gz";
const EIFEL = JSON.stringify(["Eifel", "Freeroam"]);
const ROUTE = "ta_verborgene_strecke";
const CAR = "free-roam-racing-line-test-car";

describe("free-roam personal racing line", () => {
  const sessionIds: number[] = [];

  afterAll(async () => {
    for (const id of sessionIds) await deleteSession(id);
  });

  test("basis laps are scoped to the driven free-roam route", async () => {
    const sessionId = await insertSession(CAR, EIFEL, "ac-evo");
    sessionIds.push(sessionId);
    const firstRun = await insertLap(sessionId, 1, 118.982, true, null, 0, null, null, null, null, "pace");
    const secondRun = await insertLap(sessionId, 2, 119.5, true, null, 0, null, null, null, null, "pace");
    await db.insert(timeAttackRuns).values([
      { lapId: firstRun, map: "eifel", routeId: ROUTE, splitsMs: "[]" },
      { lapId: secondRun, map: "eifel", routeId: "ta_other_route", splitsMs: "[]" },
    ]).run();
    await attributeSessionToSelf(sessionId);
    try {
      const basis = await selectBasisLaps("ac-evo", EIFEL, CAR, ROUTE);
      expect(basis.laps.map((lap) => lap.id)).toEqual([firstRun]);
    } finally {
      await deleteLapOnly(secondRun);
      await deleteLapOnly(firstRun);
    }
  }, 60_000);

  test("a lap is compared with the line of the route it was driven on", async () => {
    const sessionId = await insertSession(CAR, EIFEL, "ac-evo");
    sessionIds.push(sessionId);
    const routeLap = await insertLap(sessionId, 1, 118.982, true, null, 0, null, null, null, null, "pace");
    const plainLap = await insertLap(sessionId, 2, 119.5, true, null, 0, null, null, null, null, "pace");
    await db.insert(timeAttackRuns).values({ lapId: routeLap, map: "eifel", routeId: ROUTE, splitsMs: "[60000,null]" }).run();
    const lines = [
      { trackId: racingLineTrackKey(EIFEL, ROUTE), lapId: routeLap, line: { status: "insufficient-data", reason: "no-drive" } },
      { trackId: racingLineTrackKey(EIFEL), lapId: plainLap, line: { status: "insufficient-data", reason: "too-few-laps" } },
    ] as const;
    for (const { trackId, lapId, line } of lines) {
      const filePath = racingLineRelativePath("ac-evo", trackId, CAR);
      await writeRacingLineSvg(filePath, line);
      await putRacingLineCache({ gameId: "ac-evo", trackId, carId: CAR, lapSetHash: "test", algorithmVersion: RACING_LINE_ALGORITHM_VERSION, filePath, computedAt: new Date().toISOString() }, [lapId]);
    }

    for (const load of [getLapMetaById, getLapById]) {
      expect((await load(routeLap))?.freeRoamRun).toMatchObject({ kind: "time-attack", map: "eifel", routeId: ROUTE, checkpointsMs: [60000, null] });
      expect((await load(plainLap))?.freeRoamRun).toBeUndefined();
    }
    for (const { lapId, line } of lines) expect(await compareLapToCachedRacingLine(lapId, "ac-evo")).toEqual(line);
  }, 60_000);

  test("a finished route run supplies the route boundary and segments to the line solve", async () => {
    const packets = readRecordedTelemetry("ac-evo", FIXTURE).packets.slice(1254);
    const input = racingLineBuildInputFromLaps("ac-evo", EIFEL, [{ id: 1, telemetry: packets }], "free-roam", "car", ROUTE);
    if ("status" in input) throw new Error(`expected build input, got ${input.status}`);
    expect(input.leftEdge.length).toBeGreaterThan(20);
    expect(input.rightEdge.length).toBeGreaterThan(20);
    expect(input.segments.length).toBeGreaterThan(0);
    const solved = solveRacingLine(input);
    expect(solved.status).toBe("ready");
    if (solved.status === "ready") {
      expect(solved.corners.length).toBeGreaterThan(0);
      expect(solved.line.length).toBeGreaterThan(2_400);
    }
  }, 60_000);
});
