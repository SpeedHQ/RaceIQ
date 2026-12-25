import { afterAll, describe, expect, test } from "bun:test";
import { db } from "@raceiq/db";
import { timeAttackRuns } from "@raceiq/db/schema";
import { deleteLapOnly, insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { racingLineBuildInputFromLaps, selectBasisLaps } from "@raceiq/backend-core/racing-line/build";
import { solveRacingLine } from "@raceiq/backend-core/racing-line/solve";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { readRecordedTelemetry } from "../../../src/session-capture/replay-packets";
import { attributeSessionToSelf } from "../../support/self-attribution";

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
