import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { getRacingLineCache } from "@raceiq/db/racing-line-cache-queries";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import {
  clearRacingLineCache,
  fetchRacingLine,
  getLapRacingLine,
  getRacingLine,
  importRacingLineFixture,
  pollRacingLine,
  type ImportedFixture,
} from "../support/racing-line-fixtures";

type Ready = Extract<PersonalRacingLine, { status: "ready" }>;

async function pollReady(fixture: ImportedFixture): Promise<Ready> {
  const line = await pollRacingLine(fixture.gameId, fixture.trackId, fixture.carId);
  if (line.status !== "ready") throw new Error(`expected ready, got ${JSON.stringify(line).slice(0, 200)}`);
  return line;
}

describe("racing line route contract", () => {
  const sessionIds: number[] = [];

  afterAll(async () => {
    for (const id of sessionIds) await deleteSession(id);
  });

  test("too few laps is insufficient-data/too-few-laps without a cache row", async () => {
    const sessionId = await insertSession("lonely-car", "lonely-track", "fm-2023");
    sessionIds.push(sessionId);
    await insertLap(sessionId, 1, 61, true, null, 0, null, null, null, null, null);
    expect(await fetchRacingLine("fm-2023", "lonely-track", "lonely-car")).toEqual({ status: "insufficient-data", reason: "too-few-laps" });
    expect(await getRacingLineCache("fm-2023", "lonely-track", "lonely-car")).toBeNull();
  });

  test("bad requests are 400, an unknown lap is 404 and a lap of another game is 409", async () => {
    expect((await getRacingLine(null, "5", "3631")).status).toBe(400);
    expect((await getLapRacingLine(null, 1)).status).toBe(400);
    expect((await getLapRacingLine("fm-2023", 987_654_321)).status).toBe(404);
    const sessionId = await insertSession("lonely-car", "lonely-track", "acc");
    sessionIds.push(sessionId);
    const lapId = await insertLap(sessionId, 1, 61, true, null, 0, null, null, null, null, null);
    const mismatch = await getLapRacingLine("fm-2023", lapId);
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toEqual({ error: "Lap belongs to a different game" });
  });
});

describe("racing line lap set lifecycle (fm-2023)", () => {
  let first: ImportedFixture;
  let second: ImportedFixture | undefined;
  let initial: Ready;

  beforeAll(async () => {
    first = await importRacingLineFixture("fm-2023");
    initial = await pollReady(first);
  }, 180_000);

  afterAll(async () => {
    await second?.dispose();
    await first.dispose();
  });

  test("first request for an uncached key is computing, then serves the ready line", async () => {
    await clearRacingLineCache(first.gameId, first.trackId, first.carId);
    expect((await fetchRacingLine(first.gameId, first.trackId, first.carId)).status).toBe("computing");
    const settled = await pollReady(first);
    expect(settled.basis.lapSetHash).toBe(initial.basis.lapSetHash);
    expect((await getRacingLineCache(first.gameId, first.trackId, first.carId))?.lapSetHash).toBe(settled.basis.lapSetHash);
    expect((await getLapRacingLine(first.gameId, settled.basis.lapIds[0]!)).status).toBe(200);
  });

  test("importing an additional eligible lap rebuilds the line with a new lapSetHash", async () => {
    second = await importRacingLineFixture("fm-2023");
    expect((await fetchRacingLine(first.gameId, first.trackId, first.carId)).status).toBe("computing");
    const rebuilt = await pollReady(first);
    expect(rebuilt.basis.lapSetHash).not.toBe(initial.basis.lapSetHash);
    expect(rebuilt.basis.lapIds.length).toBeGreaterThan(initial.basis.lapIds.length);
  });
});
