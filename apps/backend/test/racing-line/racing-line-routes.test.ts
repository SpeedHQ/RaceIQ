import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { racingLineLaps, sessions } from "@raceiq/db/schema";
import { getRacingLineCache, getRacingLineForLap } from "@raceiq/db/racing-line-cache-queries";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import { deleteLap, insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { loadGeneratedRacingLineReference, resolveLapAnalysisContext } from "@raceiq/backend-core/lap-analysis/insights";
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

  test("IC3: missing or invalid X-Game-Id is a 400 on both routes, as is a missing key", async () => {
    expect((await getRacingLine(null, "5", "3631")).status).toBe(400);
    const invalid = await getRacingLine("not-a-game" as never, "5", "3631");
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "Missing or invalid X-Game-Id header" });
    expect((await getLapRacingLine(null, 1)).status).toBe(400);
    const noKey = await getRacingLine("fm-2023", "", "");
    expect(noKey.status).toBe(400);
  });

  test("IC3: an unsupported game is unavailable/unsupported-game and writes no cache row", async () => {
    const response = await getRacingLine("iracing", "monza", "ferrari");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "unavailable", reason: "unsupported-game" });
    expect(await getRacingLineCache("iracing", "monza", "ferrari")).toBeNull();
  });

  test("IC3: too few laps is insufficient-data/too-few-laps without a cache row", async () => {
    expect(await fetchRacingLine("fm-2023", "no-such-track", "no-such-car")).toEqual({ status: "insufficient-data", reason: "too-few-laps" });
    expect(await getRacingLineCache("fm-2023", "no-such-track", "no-such-car")).toBeNull();

    const sessionId = await insertSession("lonely-car", "lonely-track", "fm-2023");
    sessionIds.push(sessionId);
    await insertLap(sessionId, 1, 61, true, null, 0, null, null, null, null, null);
    expect(await fetchRacingLine("fm-2023", "lonely-track", "lonely-car")).toEqual({ status: "insufficient-data", reason: "too-few-laps" });
    expect(await getRacingLineCache("fm-2023", "lonely-track", "lonely-car")).toBeNull();
  });

  test("lap comparison: unknown lap is 404 and a lap of another game is 409", async () => {
    const unknown = await getLapRacingLine("fm-2023", 987_654_321);
    expect(unknown.status).toBe(404);
    const sessionId = await insertSession("lonely-car", "lonely-track", "acc");
    sessionIds.push(sessionId);
    const lapId = await insertLap(sessionId, 1, 61, true, null, 0, null, null, null, null, null);
    const mismatch = await getLapRacingLine("fm-2023", lapId);
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toEqual({ error: "Lap belongs to a different game" });
    expect((await getLapRacingLine("acc", "not-a-number")).status).toBe(400);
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

  test("B4: concurrent requests for a stale key both see computing, then both see the same ready line", async () => {
    await clearRacingLineCache(first.gameId, first.trackId, first.carId);
    const [a, b] = await Promise.all([
      fetchRacingLine(first.gameId, first.trackId, first.carId),
      fetchRacingLine(first.gameId, first.trackId, first.carId),
    ]);
    expect(a.status).toBe("computing");
    expect(b.status).toBe("computing");
    const settled = await pollReady(first);
    const again = await fetchRacingLine(first.gameId, first.trackId, first.carId);
    expect(again).toEqual(settled);
    expect(settled.basis.lapSetHash).toBe(initial.basis.lapSetHash);
  });

  test("IC4/B4: importing an additional eligible lap moves the response to computing, then ready with a new lapSetHash", async () => {
    second = await importRacingLineFixture("fm-2023");
    expect(second.trackId).toBe(first.trackId);
    expect(second.carId).toBe(first.carId);
    const during = await fetchRacingLine(first.gameId, first.trackId, first.carId);
    expect(during.status).toBe("computing");
    const rebuilt = await pollReady(first);
    expect(rebuilt.basis.lapSetHash).not.toBe(initial.basis.lapSetHash);
    expect(rebuilt.basis.lapIds.length).toBeGreaterThan(initial.basis.lapIds.length);
    const row = await getRacingLineCache(first.gameId, first.trackId, first.carId);
    expect(row?.lapSetHash).toBe(rebuilt.basis.lapSetHash);
  });

  test("IC4: removing a basis lap changes the hash again and never serves the old line under the new hash", async () => {
    const withSecond = await pollReady(first);
    await second!.dispose();
    second = undefined;
    const during = await fetchRacingLine(first.gameId, first.trackId, first.carId);
    expect(during.status).toBe("computing");
    const restored = await pollReady(first);
    expect(restored.basis.lapSetHash).not.toBe(withSecond.basis.lapSetHash);
    expect(restored.basis.lapSetHash).toBe(initial.basis.lapSetHash);
  });

  test("keys never mix: another car or another game with the same ids has no laps", async () => {
    expect(await fetchRacingLine(first.gameId, first.trackId, "another-car")).toEqual({ status: "insufficient-data", reason: "too-few-laps" });
    expect(await fetchRacingLine("acc", first.trackId, first.carId)).toEqual({ status: "insufficient-data", reason: "too-few-laps" });
  });

  test("lap comparison for a ready key of another game is 409", async () => {
    const lapId = initial.basis.lapIds[0]!;
    expect((await getLapRacingLine("acc", lapId)).status).toBe(409);
    expect((await getLapRacingLine("fm-2023", lapId)).status).toBe(200);
  });

  test("B8: the generated line feeds lap insights only once ready, and only when no bundled line exists", async () => {
    const lap = await getLapById(initial.basis.lapIds[0]!);
    const { gameId, trackId, carId } = first;
    await clearRacingLineCache(gameId, trackId, carId);
    expect(await loadGeneratedRacingLineReference(gameId, trackId, carId)).toBeUndefined();
    expect(resolveLapAnalysisContext(gameId, trackId, lap!.telemetry).racingLine?.source).toBe("unavailable");

    const ready = await pollReady(first);
    const generated = await loadGeneratedRacingLineReference(gameId, trackId, carId);
    expect(generated?.source).toBe("generated");
    expect(generated?.points).toHaveLength(ready.line.points.length);
    const context = resolveLapAnalysisContext(gameId, trackId, lap!.telemetry, generated);
    expect(context.racingLine?.source).toBe("generated");

    const bundled = resolveLapAnalysisContext("acc", "2", lap!.telemetry, generated);
    expect(bundled.racingLine?.source).toBe("track-data");
  });

  test("no-track-boundaries: a key with enough laps but no boundary data is unavailable", async () => {
    for (const id of first.sessionIds) await db.update(sessions).set({ trackId: "uncurated-track" }).where(eq(sessions.id, id)).run();
    const line = await pollRacingLine(first.gameId, "uncurated-track", first.carId);
    expect(line).toEqual({ status: "unavailable", reason: "no-track-boundaries" });
    await clearRacingLineCache(first.gameId, "uncurated-track", first.carId);
    for (const id of first.sessionIds) await db.update(sessions).set({ trackId: first.trackId }).where(eq(sessions.id, id)).run();
  });

  test("the line lives in an svg under the data dir, links its basis laps, and goes away with them", async () => {
    const ready = await pollReady(first);
    const row = await getRacingLineCache(first.gameId, first.trackId, first.carId);
    const relative = join("racing-lines", first.gameId, encodeURIComponent(first.trackId), `${encodeURIComponent(first.carId)}.svg`);
    expect(row?.filePath).toBe(relative);
    const file = join(resolveDataDir(), relative);
    const svg = readFileSync(file, "utf8");
    expect(svg).toContain('class="personal-racing-line"');
    expect(svg).toContain('class="brake-point"');
    expect(svg).toContain('class="throttle-point"');

    const links = await db.select({ lapId: racingLineLaps.lapId }).from(racingLineLaps).where(eq(racingLineLaps.trackId, first.trackId)).all();
    expect(links.map((link) => link.lapId).sort()).toEqual([...ready.basis.lapIds].sort());
    expect((await getRacingLineForLap(ready.basis.lapIds[0]!))?.filePath).toBe(relative);

    for (const lapId of ready.basis.lapIds) await deleteLap(lapId);
    expect(await getRacingLineCache(first.gameId, first.trackId, first.carId)).toBeNull();
    expect(existsSync(file)).toBe(false);
    expect(await db.select().from(racingLineLaps).where(eq(racingLineLaps.trackId, first.trackId)).all()).toEqual([]);
  });
});
