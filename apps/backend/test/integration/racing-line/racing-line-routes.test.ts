import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { getRacingLineCache } from "@raceiq/db/racing-line-cache-queries";
import { laps } from "@raceiq/db/schema";
import {
  deleteTune,
  deleteTuneAssignment,
  insertTune,
  setTuneAssignment,
  updateLapTune,
} from "@raceiq/db/tune-queries";
import { deleteLapOnly, insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import * as lapReads from "@raceiq/backend-core/db/lap-read-queries";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { loadRacingLineReference } from "@raceiq/backend-core/live-strategy/racing-line-markers";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import {
  clearRacingLineCache,
  fetchRacingLine,
  getLapRacingLine,
  getRacingLine,
  importRacingLineFixture,
  pollRacingLine,
  runRacingLineBuildsInline,
  type ImportedFixture,
} from "../../support/racing-line-fixtures";

runRacingLineBuildsInline();

type Ready = Extract<PersonalRacingLine, { status: "ready" }>;

async function pollReady(fixture: ImportedFixture): Promise<Ready> {
  const line = await pollRacingLine(fixture.gameId, fixture.trackId, fixture.carId);
  if (line.status !== "ready") throw new Error(`expected ready, got ${JSON.stringify(line).slice(0, 200)}`);
  return line;
}

function basisPaceLaps(fixture: ImportedFixture) {
  const paceLaps = fixture.laps.filter((lap) => lap.classification === "pace");
  const fastest = Math.min(...paceLaps.map((lap) => lap.lapTime));
  const basis = paceLaps.filter((lap) => lap.lapTime <= fastest * 1.07);
  return { fastest, basis };
}

function sortedLapIds(lapIds: readonly number[]): number[] {
  return [...lapIds].sort((a, b) => a - b);
}

describe("racing line route contract", () => {
  const sessionIds: number[] = [];

  afterAll(async () => {
    for (const id of sessionIds) await deleteSession(id);
  });

  test("no laps is insufficient-data/too-few-laps without a cache row", async () => {
    const sessionId = await insertSession("lonely-car", "lonely-track", "fm-2023");
    sessionIds.push(sessionId);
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

  test("a lap comparison decodes telemetry only once the line is ready", async () => {
    const lapId = initial.basis.lapIds[0]!;
    await clearRacingLineCache(first.gameId, first.trackId, first.carId);
    const decode = spyOn(lapReads, "getLapById");
    try {
      const computing = await getLapRacingLine(first.gameId, lapId);
      expect(computing.status).toBe(200);
      expect(await computing.json()).toMatchObject({ status: "computing" });
      expect(decode).not.toHaveBeenCalled();

      await pollReady(first);
      const ready = await getLapRacingLine(first.gameId, lapId);
      expect(await ready.json()).toMatchObject({ status: "ready", basisLapSetHash: initial.basis.lapSetHash });
      expect(decode).toHaveBeenCalledTimes(1);

      decode.mockResolvedValueOnce(null);
      expect((await getLapRacingLine(first.gameId, lapId)).status).toBe(404);
    } finally {
      decode.mockRestore();
    }
  }, 120_000);

  test("importing an additional eligible lap rebuilds the line with a new lapSetHash", async () => {
    second = await importRacingLineFixture("fm-2023");
    expect((await fetchRacingLine(first.gameId, first.trackId, first.carId)).status).toBe("computing");
    const rebuilt = await pollReady(first);
    expect(rebuilt.basis.lapSetHash).not.toBe(initial.basis.lapSetHash);
    expect(rebuilt.basis.lapIds.length).toBeGreaterThan(initial.basis.lapIds.length);
  });
});

describe("racing line basis scope and confidence (ac-evo)", () => {
  let fixture: ImportedFixture;

  beforeAll(async () => {
    fixture = await importRacingLineFixture("ac-evo");
    await pollReady(fixture);
  }, 180_000);

  afterAll(async () => {
    await fixture.dispose();
  });

  test("ready line reports car scope and the basis lap ids within 107% of the fastest eligible lap", async () => {
    const line = await pollReady(fixture);
    expect(line.basis.scope).toBe("car");
    const expectedIds = sortedLapIds(basisPaceLaps(fixture).basis.map((lap) => lap.lapId));
    expect(sortedLapIds(line.basis.lapIds)).toEqual(expectedIds);
  }, 120_000);

  test("a lap more than 107% slower is not basis-eligible and leaves the ready line unchanged", async () => {
    const baseline = await pollReady(fixture);
    const { fastest } = basisPaceLaps(fixture);
    const sessionId = await insertSession(fixture.carId, fixture.trackId, fixture.gameId);
    try {
      await insertLap(sessionId, 1, fastest * 1.2, true, null, 0, null, null, null, null, "pace");
      const next = await fetchRacingLine(fixture.gameId, fixture.trackId, fixture.carId);
      expect(next.status).toBe("ready");
      if (next.status !== "ready") return;
      expect(next.basis.lapSetHash).toBe(baseline.basis.lapSetHash);
      expect(next.basis.lapIds).toEqual(baseline.basis.lapIds);
    } finally {
      await deleteSession(sessionId);
    }
  }, 120_000);

  test("assigning a tune and stamping on-pace laps rebuilds with tune scope and a new hash", async () => {
    const baseline = await pollReady(fixture);
    const basis = basisPaceLaps(fixture).basis;
    const tuneId = await insertTune({
      gameId: fixture.gameId,
      name: "Racing line route test tune",
      author: "test",
      carId: fixture.carId,
      trackId: fixture.trackId,
      category: "race",
      description: "",
      settings: "{}",
    });
    try {
      await setTuneAssignment(fixture.gameId, fixture.carId, fixture.trackId, tuneId);
      for (const lap of basis) await updateLapTune(lap.lapId, tuneId);
      const next = await fetchRacingLine(fixture.gameId, fixture.trackId, fixture.carId);
      expect(next.status).toBe("computing");
      const rebuilt = await pollReady(fixture);
      expect(rebuilt.basis.scope).toBe("tune");
      expect(rebuilt.basis.lapSetHash).not.toBe(baseline.basis.lapSetHash);
      expect(sortedLapIds(rebuilt.basis.lapIds)).toEqual(sortedLapIds(basis.map((lap) => lap.lapId)));
    } finally {
      await clearRacingLineCache(fixture.gameId, fixture.trackId, fixture.carId);
      for (const lap of basis) await updateLapTune(lap.lapId, null);
      await deleteTuneAssignment(fixture.gameId, fixture.carId, fixture.trackId);
      await deleteTune(tuneId);
    }
  }, 120_000);

  test("a tune with only one stamped lap falls back to car scope", async () => {
    const basis = basisPaceLaps(fixture).basis;
    const stampedLap = basis[0]!;
    const tuneId = await insertTune({
      gameId: fixture.gameId,
      name: "Racing line route test tune",
      author: "test",
      carId: fixture.carId,
      trackId: fixture.trackId,
      category: "race",
      description: "",
      settings: "{}",
    });
    try {
      await setTuneAssignment(fixture.gameId, fixture.carId, fixture.trackId, tuneId);
      await updateLapTune(stampedLap.lapId, tuneId);
      const line = await pollReady(fixture);
      expect(line.basis.scope).toBe("car");
      expect(sortedLapIds(line.basis.lapIds)).toEqual(sortedLapIds(basis.map((lap) => lap.lapId)));
    } finally {
      await updateLapTune(stampedLap.lapId, null);
      await deleteTuneAssignment(fixture.gameId, fixture.carId, fixture.trackId);
      await deleteTune(tuneId);
    }
  }, 120_000);

  test("raising the slower lap beyond 107% rebuilds from the remaining laps", async () => {
    const { fastest, basis } = basisPaceLaps(fixture);
    const slowerLap = basis.reduce((slowest, lap) => (lap.lapTime > slowest.lapTime ? lap : slowest));
    const remaining = basis.filter((lap) => lap.lapId !== slowerLap.lapId).map((lap) => lap.lapId);
    try {
      await db.update(laps).set({ lapTime: fastest * 1.2 }).where(eq(laps.id, slowerLap.lapId)).run();
      expect((await fetchRacingLine(fixture.gameId, fixture.trackId, fixture.carId)).status).toBe("computing");
      const rebuilt = await pollReady(fixture);
      expect(sortedLapIds(rebuilt.basis.lapIds)).toEqual(sortedLapIds(remaining));
    } finally {
      await db.update(laps).set({ lapTime: slowerLap.lapTime }).where(eq(laps.id, slowerLap.lapId)).run();
    }
  }, 120_000);

  test("every corner target on the wire carries high or low confidence", async () => {
    const line = await pollReady(fixture);
    expect(line.corners.length).toBeGreaterThan(0);
    for (const corner of line.corners) {
      expect(corner.confidence === "high" || corner.confidence === "low").toBe(true);
    }
  }, 120_000);

  test("a single clean lap builds a ready line and wakes the marker loader", async () => {
    const { basis } = basisPaceLaps(fixture);
    const keep = basis[0]!;
    for (const lap of fixture.laps) {
      if (lap.lapId !== keep.lapId) await deleteLapOnly(lap.lapId);
    }
    await clearRacingLineCache(fixture.gameId, fixture.trackId, fixture.carId);
    const reference = await loadRacingLineReference(fixture.gameId, fixture.trackId, fixture.carId);
    expect(reference?.line.basis.lapIds).toEqual([keep.lapId]);
    const line = await fetchRacingLine(fixture.gameId, fixture.trackId, fixture.carId);
    expect(line.status).toBe("ready");
    if (line.status !== "ready") return;
    expect(line.basis.lapIds).toEqual([keep.lapId]);
  }, 180_000);
});
