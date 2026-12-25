import { afterEach, expect, test } from "bun:test";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { GameIdSchema, type GameId } from "@raceiq/shared/games/ids";
import {
  dashboardCarIdentity,
  dashboardTrackIdentity,
  isDashboardOwned,
  isDashboardRecapEligible,
  isInDashboardInterval,
  reduceDashboard,
  reduceDashboardLaps,
  reduceDashboardRecapHistory,
  selectDashboardRecentSessions,
  validateDashboardRequest,
  type DashboardRequest,
  type DashboardResponse,
  type DashboardSessionType,
} from "@raceiq/shared/racing/sessions/dashboard";
import { dashboardSummaryState, dashboardSessionSummaries, laps, sessionResults, sessions, timeAttackRuns } from "@raceiq/db/schema";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { getAllAcEvoFreeRoamRoutes, timeAttackRouteFacts } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import type { LapMeta, SessionMeta, SessionOwnership } from "@raceiq/shared/racing/sessions/types";
import { DASHBOARD_PROCESSOR_VERSION, prepareDashboardPublicationCandidate, publishDashboardSession } from "@raceiq/backend-core/db/dashboard-summary-queries";
import { getDashboard } from "@raceiq/backend-core/db/dashboard-queries";
import { client, db } from "@raceiq/db";
import { dashboardRoutes } from "../../../src/routes/dashboard-routes";
import { sourceDashboardReference } from "../../benchmarks/dashboard-read-model-reference";

const ownedSessionIds: number[] = [];
const request: DashboardRequest = {
  from: "2026-01-01T00:00:00.000Z",
  to: "2027-01-01T00:00:00.000Z",
};

// Several tests create hundreds of sessions; per-session deletion and tombstone
// publication can exceed the default hook budget on a loaded CI runner.
afterEach(async () => {
  for (const id of ownedSessionIds.splice(0)) {
    await deleteSession(id);
    const tombstone = await prepareDashboardPublicationCandidate(id);
    if (tombstone) await publishDashboardSession(tombstone);
  }
}, 120_000);

async function addSession(
  gameId: GameId, createdAt: string, ownership: SessionOwnership = "mine",
  carId: number | string | null = 7, trackId: number | string | null = 8,
) {
  const inserted = await db.insert(sessions).values({
    gameId, carId: carId === null ? "" : String(carId), trackId: trackId === null ? "" : String(trackId),
    ownership, createdAt,
  }).returning({ id: sessions.id }).get();
  ownedSessionIds.push(inserted.id);
  return inserted.id;
}

/** Bulk setup for tests that need many sessions; same rows as repeated addSession/addLap with defaults. */
async function addSessionsWithLaps(
  specs: Array<{
    gameId: GameId; createdAt: string;
    laps: Array<{ lapNumber: number; lapTime: number; isValid: boolean; createdAt: string }>;
  }>,
): Promise<number[]> {
  const inserted = await db.insert(sessions).values(specs.map((spec) => ({
    gameId: spec.gameId, carId: "7", trackId: "8", ownership: "mine" as SessionOwnership, createdAt: spec.createdAt,
  }))).returning({ id: sessions.id }).all();
  const ids = inserted.map((row) => row.id);
  ownedSessionIds.push(...ids);
  await db.insert(laps).values(specs.flatMap((spec, index) =>
    spec.laps.map((lap) => ({ sessionId: ids[index]!, ...lap })))).run();
  return ids;
}

async function addLap(
  sessionId: number, lapNumber: number, lapTime: number, isValid = true,
  createdAt = "2026-06-01T12:00:00.000Z",
) {
  await db.insert(laps).values({ sessionId, lapNumber, lapTime, isValid, createdAt }).run();
}

function parseGameId(value: string): GameId {
  return GameIdSchema.parse(value);
}

function asLap(row: {
  id: number; sessionId: number; lapNumber: number; lapTime: number; isValid: boolean;
  createdAt: string; gameId: string; ownership: string; carId: string;
  trackId: string; classification?: LapMeta["classification"];
}): LapMeta {
  if (row.ownership !== "mine" && row.ownership !== "others") throw new Error(`Unexpected session ownership: ${row.ownership}`);
  return { ...row, processing: { state: "ready", stage: null, error: null }, classification: row.classification ?? null, gameId: parseGameId(row.gameId), ownership: row.ownership, invalidReason: undefined };
}

const baseLap = (overrides: Partial<LapMeta> = {}): LapMeta => ({
  id: 1, sessionId: 1, lapNumber: 1, lapTime: 90, isValid: true,
  classification: null,
  createdAt: "2026-06-01T12:00:00.000Z", gameId: "acc" as GameId,
  ownership: "mine", carId: "7", trackId: "8",
  processing: { state: "ready", stage: null, error: null },
  ...overrides,
});
const baseSession = (overrides: Partial<SessionMeta> = {}): SessionMeta => ({
  id: 1, gameId: "acc" as GameId, carId: "7", trackId: "8",
  ownership: "mine", createdAt: "2026-06-01T12:00:00.000Z", sessionType: "race",
  processing: { state: "ready", stage: null, error: null },
  ...overrides,
});

function referenceDashboardFacts(
  laps: readonly LapMeta[], sessions: readonly SessionMeta[], req: DashboardRequest,
  trackLengths: Readonly<Record<string, number>> = {},
) {
  const stamp = (value: string) => Date.parse(value.replace(" ", "T").replace(/(T\d\d:\d\d:\d\d)(?:\.(\d+))?$/, "$1$2Z"));
  const inside = (value: string) => stamp(value) >= stamp(req.from) && stamp(value) < stamp(req.to);
  const owns = (row: { ownership?: string | null; gameId?: GameId | null }) =>
    row.ownership === "mine" && !!row.gameId && (!req.gameId || row.gameId === req.gameId);
  const periodSessions = sessions.filter((session) => owns(session) && inside(session.createdAt));
  const sessionById = new Map(periodSessions.map((session) => [session.id, session]));
  const identity = (gameId: GameId, native: number | string | null | undefined) => {
    const value = native == null ? null : String(native);
    if (value == null || value === "" || value === "-1") return null;
    return { key: `${gameId}:${value}`, value };
  };
  const rows = laps.filter((lap) => owns(lap) && inside(lap.createdAt) && sessionById.has(lap.sessionId));
  const distribution = new Map<string, { gameId: GameId; identity: string; seconds: number }>();
  type ReferenceFavourite = {
    gameId: GameId; identity: string; nativeId: string; seconds: number; laps: number;
    sessions: Set<number>; distanceMeters: number; distanceLaps: number; podiums: number; hasEvidence: boolean;
  };
  const favourites: Record<"track" | "car", Map<string, ReferenceFavourite>> = { track: new Map(), car: new Map() };
  for (const lap of rows) {
    const track = identity(lap.gameId!, lap.trackId);
    if (track) {
      const row = distribution.get(track.key) ?? { gameId: lap.gameId!, identity: String(track.value), seconds: 0 };
      if (Number.isFinite(lap.lapTime) && lap.lapTime > 0) row.seconds += lap.lapTime;
      distribution.set(track.key, row);
    }
    if (!Number.isFinite(lap.lapTime) || lap.lapTime <= 0 || lap.invalidReason === "incomplete") continue;
    for (const [field, native] of [["track", lap.trackId], ["car", lap.carId]] as const) {
      const item = identity(lap.gameId!, native);
      if (!item) continue;
      const map = favourites[field];
      const aggregate = map.get(item.key) ?? { gameId: lap.gameId!, identity: String(item.value), nativeId: item.value, seconds: 0, laps: 0, sessions: new Set<number>(), distanceMeters: 0, distanceLaps: 0, podiums: 0, hasEvidence: false };
      aggregate.seconds += lap.lapTime;
      aggregate.laps++;
      aggregate.sessions.add(lap.sessionId);
      const distance = trackLengths[`${lap.gameId}:${lap.trackId}`];
      if (Number.isFinite(distance) && distance > 0) { aggregate.distanceMeters += distance; aggregate.distanceLaps++; }
      map.set(item.key, aggregate);
    }
  }
  for (const session of periodSessions) {
    if (!session.gameId) continue;
    for (const field of ["track", "car"] as const) {
      const item = field === "track" ? identity(session.gameId, session.trackId) : identity(session.gameId, session.carId);
      const aggregate = item && favourites[field].get(item.key);
      if (aggregate) aggregate.sessions.add(session.id);
    }
  }
  let first = 0, second = 0, third = 0, podiumEvidence = false;
  const calendar = new Map<string, { validLaps: number; positiveLaps: number; drivenSeconds: number; podiums: number }>();
  const dayOf = (value: string) => new Date(stamp(value)).toISOString().slice(0, 10);
  for (const lap of rows) {
    const day = dayOf(lap.createdAt);
    const bucket = calendar.get(day) ?? { validLaps: 0, positiveLaps: 0, drivenSeconds: 0, podiums: 0 };
    if (Number.isFinite(lap.lapTime) && lap.lapTime > 0) {
      bucket.positiveLaps++;
      bucket.drivenSeconds += lap.lapTime;
      if (lap.isValid) bucket.validLaps++;
    }
    calendar.set(day, bucket);
  }
  const firstDay = dayOf(req.from);
  const lastDay = dayOf(new Date(stamp(req.to) - 1).toISOString());
  const [firstYear, firstMonth, firstDate] = firstDay.split("-").map(Number);
  const [lastYear, lastMonth, lastDate] = lastDay.split("-").map(Number);
  const firstUtcDay = Date.UTC(firstYear!, firstMonth! - 1, firstDate!);
  const lastUtcDay = Date.UTC(lastYear!, lastMonth! - 1, lastDate!);
  const dayCount = (lastUtcDay - firstUtcDay) / 86_400_000 + 1;
  if (dayCount >= 1 && dayCount <= 367) {
    for (let cursor = firstUtcDay; cursor <= lastUtcDay; cursor += 86_400_000) {
      const day = new Date(cursor).toISOString().slice(0, 10);
      if (!calendar.has(day)) calendar.set(day, { validLaps: 0, positiveLaps: 0, drivenSeconds: 0, podiums: 0 });
    }
  } else {
    calendar.clear();
  }
  for (const session of periodSessions) {
    if (session.resultOutcomeStatus !== "confirmed" || session.resultClassification !== "finished"
      || !session.gameId || !Number.isInteger(session.finishingPosition) || (session.finishingPosition ?? 0) <= 0
      || !session.sessionType?.trim().toLowerCase().startsWith("race")) continue;
    const position = session.finishingPosition!;
    for (const field of ["track", "car"] as const) {
      const item = field === "track" ? identity(session.gameId, session.trackId) : identity(session.gameId, session.carId);
      if (!item) continue;
      for (const aggregate of favourites[field].values()) {
        if (aggregate.gameId !== session.gameId || String(aggregate.nativeId) !== item.value) continue;
        aggregate.hasEvidence = true;
        if (position <= 3) aggregate.podiums++;
      }
    }
    if (position <= 3) {
      podiumEvidence = true;
      if (position === 1) first++; else if (position === 2) second++; else third++;
      const bucket = calendar.get(dayOf(session.createdAt));
      if (bucket) bucket.podiums++;
    }
  }
  const winner = (map: Map<string, ReferenceFavourite>): ReferenceFavourite | null => [...map.values()].sort((a, b) =>
    b.seconds - a.seconds || b.laps - a.laps || a.gameId.localeCompare(b.gameId) || String(a.nativeId).localeCompare(String(b.nativeId)))[0] ?? null;
  const deviations: number[] = [];
  for (const session of periodSessions) {
    const eligible = rows.filter((lap) => lap.sessionId === session.id && lap.isValid && Number.isFinite(lap.lapTime) && lap.lapTime > 0);
    const contexts = new Set(eligible.map((lap) => `${identity(lap.gameId!, lap.trackId)?.key}|${identity(lap.gameId!, lap.carId)?.key}`));
    if (eligible.length < 2 || contexts.size !== 1 || contexts.has("null|null")) continue;
    const mean = eligible.reduce((sum, lap) => sum + lap.lapTime, 0) / eligible.length;
    deviations.push(Math.sqrt(eligible.reduce((sum, lap) => sum + (lap.lapTime - mean) ** 2, 0) / eligible.length));
  }
  const types: Record<DashboardSessionType, number> = { practice: 0, qualifying: 0, race: 0, unknown: 0 };
  let sessionsWithDuration = 0, sessionsWithoutDuration = 0;
  for (const session of periodSessions) {
    if (typeof session.elapsedSeconds !== "number" || !Number.isFinite(session.elapsedSeconds) || session.elapsedSeconds < 0) { sessionsWithoutDuration++; continue; }
    sessionsWithDuration++;
    const type = session.sessionType?.trim().toLowerCase();
    const kind: DashboardSessionType = type === "practice" || type?.startsWith("practice") ? "practice"
      : type === "qualifying" || type?.startsWith("qualifying") ? "qualifying"
      : type === "race" || type?.startsWith("race") ? "race" : "unknown";
    types[kind] += session.elapsedSeconds;
  }
  return {
    distribution: [...distribution.values()].sort((a, b) => b.seconds - a.seconds || a.gameId.localeCompare(b.gameId)).map(({ gameId, identity, seconds }) => ({ gameId, identity, seconds })),
    favouriteTrack: winner(favourites.track), favouriteCar: winner(favourites.car),
    consistency: deviations,
    sessionTypes: { types, sessionsWithDuration, sessionsWithoutDuration },
    podiums: { first, second, third, available: podiumEvidence },
    calendar: [...calendar].sort(([a], [b]) => a.localeCompare(b)).map(([day, values]) => ({ day, ...values })),
  };
}

test("published period bests and session counts are game-scoped and dirty minima fall through", async () => {
  const accWinner = await addSession("acc" as GameId, "2026-01-01T01:00:00.000Z");
  const accOther = await addSession("acc" as GameId, "2026-01-01T02:00:00.000Z");
  const iracingWinner = await addSession("iracing" as GameId, "2026-01-01T03:00:00.000Z");
  await addLap(iracingWinner, 1, 85, true, "2026-01-01T10:02:00.000Z");
  await addLap(accWinner, 1, 90, true, "2026-01-01T10:00:00.000Z");
  await addLap(accWinner, 2, 92, true, "2026-01-01T10:01:00.000Z");
  await addLap(accOther, 1, 94, true, "2026-01-01T11:00:00.000Z");
  for (const sessionId of [accWinner, accOther, iracingWinner]) {
    const candidate = await prepareDashboardPublicationCandidate(sessionId);
    if (!candidate || !(await publishDashboardSession(candidate))) throw new Error(`Failed to publish dashboard facts for ${sessionId}`);
  }
  const period = { from: "2026-01-01T00:00:00.000Z", to: "2026-01-02T00:00:00.000Z" };
  const allGames = await getDashboard(period);
  expect(allGames.totals).toMatchObject({ laps: 4, bestLapSeconds: 85, sessions: 3 });
  const acc = await getDashboard({ ...period, gameId: "acc" as GameId });
  expect(acc.totals).toMatchObject({ laps: 3, bestLapSeconds: 90, sessions: 2 });
  const iracing = await getDashboard({ ...period, gameId: "iracing" as GameId });
  expect(iracing.totals).toMatchObject({ laps: 1, bestLapSeconds: 85, sessions: 1 });

  await db.update(laps).set({ lapTime: 95 }).where(and(eq(laps.sessionId, accWinner), eq(laps.lapNumber, 1))).run();
  const dirtyAcc = await getDashboard({ ...period, gameId: "acc" as GameId });
  expect(dirtyAcc.totals).toMatchObject({ laps: 3, bestLapSeconds: 92, sessions: 2 });
});

test("published favourite podium evidence survives partial days and preserves unknown versus zero", async () => {
  for (const nativeId of [null, "native-car"] as const) {
    for (const position of [null, 4, 2] as const) {
      const createdAt = "2026-06-01T13:00:00.000Z";
      const own = await addSession("acc", createdAt, "mine", nativeId, nativeId);
      const other = await addSession("acc", createdAt, "others", nativeId, nativeId);
      const otherGame = await addSession("fm-2023", createdAt, "mine", nativeId, nativeId);
      for (const sessionId of [own, other, otherGame]) {
        await addLap(sessionId, 1, 90, true, createdAt);
        await addLap(sessionId, 2, 92, true, createdAt);
        await db.update(sessions).set({ sessionType: "race" }).where(eq(sessions.id, sessionId)).run();
        const resultPosition = sessionId === own ? position : 1;
        if (resultPosition !== null) {
          await client.execute({
            sql: "INSERT INTO session_results(session_id,session_type,outcome_status,classification,finishing_position) VALUES (?,'race','confirmed','finished',?)",
            args: [sessionId, resultPosition],
          });
        }
        if (sessionId === other) continue;
        const candidate = await prepareDashboardPublicationCandidate(sessionId);
        if (!candidate || !await publishDashboardSession(candidate, {
          sourceRevision: candidate.sourceRevision, captureRevision: `podium-${sessionId}`,
          duration: { status: "unavailable", elapsedSeconds: null }, sectorLayout: null,
          weather: { status: "unavailable", revision: null, conditions: null },
          trackLengthMeters: null, sourceSectorStarts: null,
        })) throw new Error(`Failed to publish ${sessionId}`);
      }
      for (const [from, to] of [
        ["2026-06-01T12:00:00.000Z", "2026-06-01T18:00:00.000Z"],
        ["2026-06-01T00:00:00.000Z", "2026-06-02T00:00:00.000Z"],
      ]) {
        const response = await getDashboard({ from: from!, to: to!, gameId: "acc" });
        expect(response.coverage.metadataComplete).toBe(true);
        expect(response.coverage.status).toBe("complete");
        expect(response.totals.laps).toBe(2);
        const reference = await sourceDashboardReference({ from: from!, to: to!, gameId: "acc" });
        expect(response.cards["fm-2023"]?.laps).toBe(2);
        expect(reference.cards).toEqual(response.cards);
        for (const favourite of [response.favouriteCar, response.favouriteTrack]) {
          if (nativeId === null) {
            expect(favourite).toBeNull();
          } else {
            expect(favourite?.nativeId).toBe(nativeId);
            expect(favourite?.podiums).toBe(position === null ? null : position <= 3 ? 1 : 0);
          }
        }
      }
      for (const sessionId of [own, other, otherGame]) {
        await deleteSession(sessionId);
        const deleted = await prepareDashboardPublicationCandidate(sessionId);
        if (deleted) await publishDashboardSession(deleted);
        ownedSessionIds.splice(ownedSessionIds.indexOf(sessionId), 1);
      }
    }
  }
});

test("historical complete month excludes contributions from later months", async () => {
  const period = { from: "2004-01-01T00:00:00.000Z", to: "2004-02-01T00:00:00.000Z", gameId: "acc" as GameId };
  for (const createdAt of ["2004-01-11T12:00:00.000Z", "2004-02-11T12:00:00.000Z"]) {
    const sessionId = await addSession("acc" as GameId, createdAt);
    await addLap(sessionId, 1, 90, true, createdAt);
    const candidate = await prepareDashboardPublicationCandidate(sessionId);
    expect(candidate).not.toBeNull();
    expect(await publishDashboardSession(candidate!, {
      sourceRevision: candidate!.sourceRevision, captureRevision: `historical-month-${sessionId}`,
      duration: { status: "unavailable", elapsedSeconds: null }, sectorLayout: null,
      weather: { status: "unavailable", revision: null, conditions: null },
      trackLengthMeters: null, sourceSectorStarts: null,
    })).toBe(true);
  }
  const actual = await getDashboard(period);
  const expected = await sourceDashboardReference(period);
  expect(actual.coverage).toMatchObject({ status: "complete", metadataComplete: true });
  for (const field of ["totals", "cards", "calendar", "favouriteTrack", "favouriteCar"] as const) {
    expect(actual[field]).toEqual(expected[field]);
  }
  expect(actual.totals.laps).toBe(1);
  expect(actual.totals.drivenSeconds).toBe(90);
});

test("monthly read routing matches source facts across leap February and recent daily data", async () => {
  const period = {
    from: "2096-01-01T00:00:00.000Z", to: "2096-04-01T00:00:00.000Z",
    gameId: "acc" as GameId,
  };
  const fixtures = [
    ["2096-01-15T12:00:00.000Z", [90, 92]],
    ["2096-02-29T12:00:00.000Z", [88, 94]],
    ["2096-03-15T12:00:00.000Z", [86, 90]],
  ] as const;
  let oldMonthSessionId: number | undefined;
  for (const [createdAt, lapTimes] of fixtures) {
    const sessionId = await addSession("acc" as GameId, createdAt);
    oldMonthSessionId ??= sessionId;
    for (const [index, lapTime] of lapTimes.entries()) await addLap(sessionId, index + 1, lapTime, true, createdAt);
    const candidate = await prepareDashboardPublicationCandidate(sessionId);
    expect(candidate).not.toBeNull();
    expect(await publishDashboardSession(candidate!, {
      sourceRevision: candidate!.sourceRevision, captureRevision: `monthly-${sessionId}`,
      duration: { status: "unavailable", elapsedSeconds: null }, sectorLayout: null,
      weather: { status: "unavailable", revision: null, conditions: null },
      trackLengthMeters: null, sourceSectorStarts: null,
    })).toBe(true);
  }

  const actual = await getDashboard(period);
  const expected = await sourceDashboardReference(period);
  expect(actual.coverage).toMatchObject({ status: "complete", metadataComplete: true });
  expect(actual.totals).toEqual(expected.totals);
  expect(actual.cards).toEqual(expected.cards);
  expect(actual.calendar).toEqual(expected.calendar);
  expect(actual.favouriteTrack).toEqual(expected.favouriteTrack);
  expect(actual.favouriteCar).toEqual(expected.favouriteCar);

  await client.execute({ sql: "UPDATE laps SET lap_time=80 WHERE session_id=? AND lap_number=1", args: [oldMonthSessionId!] });
  const dirty = await getDashboard(period);
  const correctedReference = await sourceDashboardReference(period);
  expect(dirty.coverage).toMatchObject({ status: "pending", metadataComplete: true });
  for (const field of ["totals", "cards", "calendar", "favouriteTrack", "favouriteCar"] as const) {
    expect(dirty[field]).toEqual(correctedReference[field]);
  }
  const correctedCandidate = await prepareDashboardPublicationCandidate(oldMonthSessionId!);
  expect(correctedCandidate).not.toBeNull();
  expect(await publishDashboardSession(correctedCandidate!, {
    sourceRevision: correctedCandidate!.sourceRevision, captureRevision: `monthly-corrected-${oldMonthSessionId}`,
    duration: { status: "unavailable", elapsedSeconds: null }, sectorLayout: null,
    weather: { status: "unavailable", revision: null, conditions: null },
    trackLengthMeters: null, sourceSectorStarts: null,
  })).toBe(true);
  const republished = await getDashboard(period);
  expect(republished.coverage).toMatchObject({ status: "complete", metadataComplete: true });
  for (const field of ["totals", "cards", "calendar", "favouriteTrack", "favouriteCar"] as const) {
    expect(republished[field]).toEqual(correctedReference[field]);
  }
});
test("partial UTC-day query edges bypass monthly grain without double counting", async () => {
  const period = {
    from: "2096-02-29T12:00:00.000Z", to: "2096-03-02T12:00:00.000Z",
    gameId: "acc" as GameId,
  };
  const sessionId = await addSession("acc" as GameId, "2096-02-29T12:00:00.000Z");
  await addLap(sessionId, 1, 90, true, period.from);
  await addLap(sessionId, 2, 91, true, "2096-02-29T11:59:59.999Z");
  await addLap(sessionId, 3, 92, true, "2096-03-02T11:59:59.999Z");
  await addLap(sessionId, 4, 93, true, period.to);
  const candidate = await prepareDashboardPublicationCandidate(sessionId);
  expect(candidate).not.toBeNull();
  expect(await publishDashboardSession(candidate!)).toBe(true);

  const actual = await getDashboard(period);
  const expected = await sourceDashboardReference(period);
  expect(actual.totals).toEqual(expected.totals);
  expect(actual.totals).toMatchObject({ laps: 2, validLaps: 2, validSeconds: 182 });
  expect(actual.calendar.map(({ from: _from, to: _to, ...bucket }) => bucket))
    .toEqual(expected.calendar.map(({ from: _from, to: _to, ...bucket }) => bucket));
  expect(actual.calendar.map(({ from, to }) => [from, to])).toEqual([
    [period.from, "2096-03-01T00:00:00.000Z"],
    ["2096-03-01T00:00:00.000Z", "2096-03-02T00:00:00.000Z"],
    ["2096-03-02T00:00:00.000Z", period.to],
  ]);
});

test("favourite membership deduplicates clean boundary sessions and adds dirty sessions", async () => {
  const period = { from: "2096-02-29T12:00:00.000Z", to: "2096-03-02T12:00:00.000Z", gameId: "acc" as GameId };
  const sessionId = await addSession("acc" as GameId, "2096-02-29T13:00:00.000Z");
  for (const [index, createdAt] of ["2096-02-29T13:00:00.000Z", "2096-03-01T13:00:00.000Z", "2096-03-02T11:00:00.000Z"].entries()) {
    await addLap(sessionId, index + 1, 89 + index, true, createdAt);
  }
  const candidate = await prepareDashboardPublicationCandidate(sessionId);
  expect(candidate).not.toBeNull();
  expect(await publishDashboardSession(candidate!, {
    sourceRevision: candidate!.sourceRevision, captureRevision: `boundary-members-${sessionId}`,
    duration: { status: "unavailable", elapsedSeconds: null }, sectorLayout: null,
    weather: { status: "unavailable", revision: null, conditions: null },
    trackLengthMeters: null, sourceSectorStarts: null,
  })).toBe(true);
  const clean = await getDashboard(period);
  const cleanReference = await sourceDashboardReference(period);
  expect(clean.favouriteTrack).toEqual(cleanReference.favouriteTrack);
  expect(clean.favouriteCar).toEqual(cleanReference.favouriteCar);
  expect(clean.favouriteTrack?.sessions).toBe(1);
  expect(clean.favouriteCar?.sessions).toBe(1);

  const dirtySessionId = await addSession("acc" as GameId, "2096-03-01T14:00:00.000Z");
  await addLap(dirtySessionId, 1, 92, true, "2096-03-01T14:00:00.000Z");
  const mixed = await getDashboard(period);
  const mixedReference = await sourceDashboardReference(period);
  expect(mixed.favouriteTrack).toEqual(mixedReference.favouriteTrack);
  expect(mixed.favouriteCar).toEqual(mixedReference.favouriteCar);
  expect(mixed.favouriteTrack?.sessions).toBe(2);
  expect(mixed.favouriteCar?.sessions).toBe(2);
});


test("published favorite track session count stays within requested period", async () => {
  const inPeriod = await addSession("acc" as GameId, "2026-01-01T10:00:00.000Z");
  const outOfPeriod = await addSession("acc" as GameId, "2026-01-02T10:00:00.000Z");
  await addLap(inPeriod, 1, 90, true, "2026-01-01T10:01:00.000Z");
  await addLap(outOfPeriod, 1, 90, true, "2026-01-02T10:01:00.000Z");
  for (const sessionId of [inPeriod, outOfPeriod]) {
    const candidate = await prepareDashboardPublicationCandidate(sessionId);
    if (!candidate || !(await publishDashboardSession(candidate, {
      sourceRevision: candidate.sourceRevision,
      captureRevision: `test-${sessionId}`,
      duration: { status: "unavailable", elapsedSeconds: null },
      sectorLayout: null,
      weather: { status: "unavailable", revision: null, conditions: null },
      trackLengthMeters: null,
      sourceSectorStarts: null,
    }))) throw new Error(`Failed to publish dashboard facts for ${sessionId}`);
  }

  const response = await getDashboard({
    from: "2026-01-01T00:00:00.000Z",
    to: "2026-01-02T00:00:00.000Z",
    gameId: "acc" as GameId,
  });
  expect(response.favouriteTrack).toMatchObject({ nativeId: "8", laps: 1, sessions: 1 });
});
test("getDashboard includes over 128 clean published boundary sessions without losing exact-period facts", async () => {
  const period = {
    from: "2026-10-09T00:00:00.000Z", to: "2026-10-09T00:45:00.000Z",
    gameId: "acc" as GameId,
  };
  const ids = await addSessionsWithLaps(Array.from({ length: 150 }, () => ({
    gameId: "acc" as GameId, createdAt: "2026-10-09T00:30:00.000Z",
    laps: [
      { lapNumber: 1, lapTime: 90, isValid: true, createdAt: "2026-10-09T00:31:00.000Z" },
      { lapNumber: 2, lapTime: 92, isValid: true, createdAt: "2026-10-09T00:32:00.000Z" },
      { lapNumber: 3, lapTime: 94, isValid: true, createdAt: "2026-10-09T00:46:00.000Z" },
    ],
  })));
  for (const [index, id] of ids.entries()) {
    const candidate = await prepareDashboardPublicationCandidate(id);
    if (!candidate || !(await publishDashboardSession(candidate, {
      sourceRevision: candidate.sourceRevision,
      captureRevision: `boundary-${id}`,
      duration: index === 0 ? { status: "available", elapsedSeconds: 3600 } : { status: "unavailable", elapsedSeconds: null },
      sectorLayout: null,
      weather: { status: "unavailable", revision: null, conditions: null },
      trackLengthMeters: null,
      sourceSectorStarts: null,
    }))) throw new Error(`Failed to publish dashboard facts for ${id}`);
  }

  const response = await getDashboard(period);
  expect(response.coverage).toMatchObject({
    status: "complete", metadataComplete: true, mineSessions: 150, readySessions: 150, pendingSessions: 0,
  });
  expect(response.totals).toMatchObject({
    laps: 300, positiveLaps: 300, validLaps: 300, drivenSeconds: 27300, validSeconds: 27300,
    bestLapSeconds: 90, averageLapSeconds: 91, tracks: 1, cars: 1, sessions: 150,
  });
  expect(response.calendar).toHaveLength(1);
  expect(response.calendar[0]).toMatchObject({ day: "2026-10-09", validLaps: 300, positiveLaps: 300, cleanRate: 1, drivenSeconds: 27300 });
  expect(response.consistency).toMatchObject({ sessions: 150, averageStandardDeviation: 1 });
  expect(response.consistency.deviations).toEqual([0, 0, 0, 0, 150, 0, 0]);
  expect(response.favouriteTrack).toMatchObject({ nativeId: "8", laps: 300, sessions: 150 });
  expect(response.sessionTypes).toMatchObject({ totalSeconds: 3600, sessionsWithDuration: 1, sessionsWithoutDuration: 149 });
}, 60_000);
test("getDashboard serves published metadata while capture backfill remains pending", async () => {
  const period = {
    from: "2026-10-09T00:00:00.000Z", to: "2026-10-10T00:00:00.000Z",
    gameId: "acc" as GameId,
  };
  const ids = await addSessionsWithLaps(Array.from({ length: 150 }, (_, index) => ({
    gameId: "acc" as GameId, createdAt: "2026-10-09T00:30:00.000Z",
    laps: [{ lapNumber: 1, lapTime: 90 + index, isValid: true, createdAt: "2026-10-09T00:31:00.000Z" }],
  })));
  for (const id of ids) {
    const candidate = await prepareDashboardPublicationCandidate(id);
    if (!candidate || !(await publishDashboardSession(candidate, {
      sourceRevision: candidate.sourceRevision,
      captureRevision: `metadata-only-${id}`,
      duration: { status: "unavailable", elapsedSeconds: null },
      sectorLayout: null,
      weather: { status: "unavailable", revision: null, conditions: null },
      trackLengthMeters: null,
      sourceSectorStarts: null,
    }, { metadataOnly: true }))) throw new Error(`Failed to publish metadata for ${id}`);
  }

  const response = await getDashboard(period);
  expect(response.coverage).toMatchObject({
    status: "pending", metadataComplete: true, mineSessions: 150, readySessions: 150, pendingSessions: 0,
  });
  expect(response.totals).toMatchObject({ sessions: 150, laps: 150, validLaps: 150, drivenSeconds: 24675, tracks: 1, cars: 1 });
  expect(response.favouriteTrack).toMatchObject({ nativeId: "8", laps: 150, sessions: 150 });
  expect(response.recentSessions).toHaveLength(10);
  expect(response.sessionTypes).toMatchObject({ totalSeconds: 0, sessionsWithDuration: 0, sessionsWithoutDuration: 150 });
  const backlog = await db.select({ captureDirty: dashboardSummaryState.captureDirty }).from(dashboardSummaryState)
    .where(inArray(dashboardSummaryState.sessionId, ids)).all();
  expect(backlog.map((row) => row.captureDirty)).toEqual(ids.map(() => 1));
}, 60_000);



test("dashboard HTTP keeps all-game cards while bounding exact selected-game output", async () => {
  const ids = [await addSession("iracing" as GameId, "2026-01-01T03:00:00.000Z")];
  const accIds: number[] = [];
  for (let index = 0; index < 11; index++) {
    const id = await addSession("acc" as GameId, `2026-01-01T04:${String(index).padStart(2, "0")}:00.000Z`);
    accIds.push(id);
    ids.push(id);
    await addLap(id, 1, 90 + index, true, `2026-01-01T12:${String(index).padStart(2, "0")}:00.000Z`);
  }
  await addLap(ids[0]!, 1, 85, true, "2026-01-01T12:20:00.000Z");
  await db.update(sessions).set({ sessionType: "race" }).where(eq(sessions.id, accIds[0]!)).run();
  await client.execute({ sql: "INSERT INTO session_results(session_id,session_type,outcome_status,classification,finishing_position) VALUES (?,'race','confirmed','finished',4)", args: [accIds[0]!] });
  for (const sessionId of ids) {
    const candidate = await prepareDashboardPublicationCandidate(sessionId);
    if (!candidate || !(await publishDashboardSession(candidate))) throw new Error(`Failed to publish dashboard facts for ${sessionId}`);
  }
  const podiumSource = await client.execute({
    sql: `SELECT s.ownership, s.session_type, r.session_type result_session_type, r.outcome_status,
        r.classification, r.finishing_position, p.podium_status, p.podium_position
      FROM sessions s JOIN session_results r ON r.session_id=s.id
      JOIN dashboard_session_summaries p ON p.session_id=s.id WHERE s.id=?`,
    args: [accIds[0]!],
  });
  expect(podiumSource.rows[0]).toMatchObject({
    ownership: "mine", session_type: "race", result_session_type: "race",
    outcome_status: "confirmed", classification: "finished", finishing_position: 4,
    podium_status: "confirmed", podium_position: 4,
  });
  const from = "2026-01-01T00:00:00.000Z";
  const to = "2026-01-02T00:00:00.000Z";
  const sourceOracle = await db.select({
    gameId: sessions.gameId,
    laps: sql<number>`count(${laps.id})`,
    sessions: sql<number>`count(distinct ${sessions.id})`,
    bestLapSeconds: sql<number | null>`min(case when ${laps.isValid} = 1 and ${laps.lapTime} > 0 then ${laps.lapTime} end)`,
  }).from(sessions).leftJoin(laps, and(
    eq(laps.sessionId, sessions.id),
    gte(laps.createdAt, from),
    lt(laps.createdAt, to),
  )).where(and(inArray(sessions.id, ids), eq(sessions.ownership, "mine"))).groupBy(sessions.gameId).all();
  expect(sourceOracle).toContainEqual({ gameId: "acc", laps: 11, sessions: 11, bestLapSeconds: 90 });
  expect(sourceOracle).toContainEqual({ gameId: "iracing", laps: 1, sessions: 1, bestLapSeconds: 85 });


  const query = "from=2026-01-01T00%3A00%3A00Z&to=2026-01-02T00%3A00%3A00Z";
  const selected = await dashboardRoutes.request(`/api/dashboard?${query}`, { headers: { "X-Game-Id": "acc" } });
  expect(selected.status).toBe(200);
  const response = await selected.json() as DashboardResponse;
  expect(response.totals).toMatchObject({ laps: 11, sessions: 11 });
  expect(response.cards.acc.laps).toBe(11);
  expect(response.cards.iracing.laps).toBe(1);
  expect(response.recentSessions).toHaveLength(10);
  expect(response.recentSessions.every((session) => session.gameId === "acc")).toBe(true);
  expect(JSON.stringify(response)).not.toMatch(/rawFile|capturePath|provenance|setup/i);
  expect(new TextEncoder().encode(JSON.stringify(response)).byteLength).toBeLessThan(128 * 1024);
  expect(response.podiums).toMatchObject({ total: 0, available: true });

  const allGames = await dashboardRoutes.request(`/api/dashboard?${query}`);
  expect((await allGames.json() as DashboardResponse).totals).toMatchObject({ laps: 12, sessions: 12 });
  const unavailable = await dashboardRoutes.request("/api/dashboard?from=2026-02-01T00%3A00%3A00Z&to=2026-02-02T00%3A00%3A00Z", { headers: { "X-Game-Id": "acc" } });
  expect((await unavailable.json() as DashboardResponse).podiums).toMatchObject({ total: 0, available: false });
});
test("dashboard preserves native ID zero, groups by UTC day, and retains tiny deviations", async () => {
  const inserted = await db.insert(sessions).values({
    gameId: "acc", carId: "0", trackId: "0",
    ownership: "mine", createdAt: "2026-01-01T03:00:00.000Z",
  }).returning({ id: sessions.id }).get();
  ownedSessionIds.push(inserted.id);
  await addLap(inserted.id, 1, 1, true, "2026-01-02T02:00:00.000Z");
  await addLap(inserted.id, 2, 1.00000002, true, "2026-01-02T02:01:00.000Z");
  const malformed = await db.insert(sessions).values({
    gameId: "acc", carId: "-1", trackId: "-1",
    ownership: "mine", createdAt: "2026-01-01T04:00:00.000Z",
  }).returning({ id: sessions.id }).get();
  ownedSessionIds.push(malformed.id);
  await addLap(malformed.id, 1, 2, true, "2026-01-02T02:02:00.000Z");
  const actual = await getDashboard({
    from: "2026-01-01T00:00:00.000Z", to: "2026-01-03T00:00:00.000Z",
  });
  expect(actual.totals).toMatchObject({ tracks: 1, cars: 1 });
  expect(actual.favouriteTrack?.identity).toBe("0");
  expect(actual.favouriteCar?.identity).toBe("0");
  expect(actual.calendar.find((bucket) => bucket.day === "2026-01-01")?.validLaps).toBe(0);
  expect(actual.calendar.find((bucket) => bucket.day === "2026-01-02")?.validLaps).toBe(3);
  expect(actual.consistency.averageStandardDeviation).toBeCloseTo(1e-8, 10);
});

test("consistency histogram buckets exact deviation boundaries before and after publication", async () => {
  const period = { from: "2026-06-02T00:00:00.000Z", to: "2026-06-03T00:00:00.000Z" };
  const deviations = [
    0, 0.125, 0.25, 0.75, 1.5, 5, 6,
    0.5, 1, 2, 5,
    0.09375, 0.109375, 0.1875, 0.203125,
  ];
  const ids: number[] = [];
  for (const [index, deviation] of deviations.entries()) {
    const sessionId = await addSession("acc" as GameId, `2026-06-02T${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}:00.000Z`);
    ids.push(sessionId);
    await addLap(sessionId, 1, 16 - deviation, true, "2026-06-02T12:00:00.000Z");
    await addLap(sessionId, 2, 16 + deviation, true, "2026-06-02T12:01:00.000Z");
  }
  const expected = [2, 3, 2, 2, 2, 3, 1];
  const fallback = await getDashboard(period);
  expect(fallback.consistency.deviations).toEqual(expected);
  expect(fallback.consistency.sessions).toBe(deviations.length);
  expect(fallback.consistency.averageStandardDeviation).toBeCloseTo(deviations.reduce((sum, value) => sum + value, 0) / deviations.length, 12);
  for (const id of ids) {
    const candidate = await prepareDashboardPublicationCandidate(id);
    if (!candidate || !(await publishDashboardSession(candidate))) throw new Error(`Failed to publish consistency fixture ${id}`);
  }
  const published = await getDashboard(period);
  expect(published.consistency.deviations).toEqual(expected);
  expect(published.consistency.sessions).toBe(deviations.length);
  expect(published.consistency.averageStandardDeviation).toBeCloseTo(fallback.consistency.averageStandardDeviation!, 12);
  expect((await getDashboard({ from: "2026-06-03T00:00:00.000Z", to: "2026-06-04T00:00:00.000Z" })).consistency)
    .toEqual({ sessions: 0, averageStandardDeviation: null, deviations: Array(7).fill(0) });
});

test("getDashboard treats clean previous-version publications as stale and uses source fallback", async () => {
  const isolatedRequest = { from: "2078-06-01T00:00:00.000Z", to: "2078-06-02T00:00:00.000Z" };
  const sessionId = await addSession("acc" as GameId, "2078-06-01T10:00:00.000Z");
  await addLap(sessionId, 1, 90, true, "2078-06-01T10:01:00.000Z");
  const candidate = await prepareDashboardPublicationCandidate(sessionId);
  expect(candidate).not.toBeNull();
  expect(await publishDashboardSession(candidate!, {
    sourceRevision: candidate!.sourceRevision,
    captureRevision: "capture-v1",
    duration: { status: "available", elapsedSeconds: 3600 },
    sectorLayout: null,
    weather: { status: "unavailable", revision: null, conditions: null },
    trackLengthMeters: null,
    sourceSectorStarts: null,
  })).toBe(true);
  const source = await db.select({ sourceRevision: dashboardSummaryState.sourceRevision })
    .from(dashboardSummaryState).where(eq(dashboardSummaryState.sessionId, sessionId)).get();
  expect(source).toBeDefined();
  await db.update(dashboardSummaryState).set({
    processorVersion: DASHBOARD_PROCESSOR_VERSION - 1,
    metadataDirty: 0,
    captureDirty: 0,
    publishedRevision: source!.sourceRevision,
  }).where(eq(dashboardSummaryState.sessionId, sessionId)).run();
  await db.update(dashboardSessionSummaries).set({
    processorVersion: DASHBOARD_PROCESSOR_VERSION - 1,
  }).where(eq(dashboardSessionSummaries.sessionId, sessionId)).run();

  const response = await getDashboard(isolatedRequest);
  expect(response.coverage).toMatchObject({
    status: "pending",
    mineSessions: 1,
    readySessions: 0,
    pendingSessions: 1,
  });
  expect(response.coverage.metadataComplete).toBe(true);
  expect(response.totals).toMatchObject({ laps: 1, bestLapSeconds: 90, sessions: 1 });
  expect(response.sessionTypes.sessionsWithDuration).toBe(0);
});

test("consistency fallback excludes missing canonical car and track identities", async () => {
  const period = { from: "2076-06-01T12:00:00.000Z", to: "2076-06-01T13:00:00.000Z" };
  for (const [carId, trackId] of [
    ["car-alpha", "track-alpha"], ["", "track-alpha"], ["-1", "track-alpha"],
    ["car-alpha", ""], ["car-alpha", "-1"],
  ]) {
    const sessionId = await addSession("acc" as GameId, "2076-06-01T12:00:00.000Z", "mine", carId, trackId);
    await addLap(sessionId, 1, 99, true, "2076-06-01T12:01:00.000Z");
    await addLap(sessionId, 2, 101, true, "2076-06-01T12:02:00.000Z");
  }
  const response = await getDashboard(period);
  expect(response.consistency).toEqual({
    sessions: 1, averageStandardDeviation: 1, deviations: [0, 0, 0, 0, 1, 0, 0],
  });
});

test("dashboard counts in-period laps from sessions starting before the period", async () => {
  const period = { from: "2077-06-01T00:00:00.000Z", to: "2077-06-02T00:00:00.000Z" };
  const sessionId = await addSession("acc" as GameId, "2077-05-31T23:59:00.000Z");
  await addLap(sessionId, 1, 90, true, "2077-05-31T23:59:59.000Z");
  await addLap(sessionId, 2, 88, true, "2077-06-01T00:01:00.000Z");
  const actual = await getDashboard(period);
  const reference = await sourceDashboardReference(period);
  expect(actual.totals).toMatchObject({ laps: 1, validLaps: 1, sessions: 1, drivenSeconds: 88, bestLapSeconds: 88 });
  expect(actual.cards.acc).toEqual({ laps: 1, drivenSeconds: 88 });
  expect(reference.totals).toEqual(actual.totals);
});

test("getDashboard matches the independent reducer for bounded source fallback", async () => {
  const isolatedRequest = { from: "2079-06-01T00:00:00.000Z", to: "2079-06-05T00:00:00.000Z" };
  const sessionIds = [
    await addSession("acc" as GameId, "2079-06-01T10:00:00.000Z"),
    await addSession("acc" as GameId, "2079-06-02T10:00:00.000Z"),
    await addSession("iracing" as GameId, "2079-06-03T10:00:00.000Z"),
    await addSession("acc" as GameId, "2079-06-04T10:00:00.000Z", "others"),
  ];
  await addLap(sessionIds[0]!, 1, 90, true, "2079-06-01T10:01:00.000Z");
  await addLap(sessionIds[0]!, 2, 92, false, "2079-06-01T10:02:00.000Z");
  await addLap(sessionIds[1]!, 1, 88, true, "2079-06-02T10:01:00.000Z");
  await addLap(sessionIds[2]!, 1, 101, true, "2079-06-03T10:01:00.000Z");
  await addLap(sessionIds[3]!, 1, 70, true, "2079-06-04T10:01:00.000Z");
  const rows = await db.select({
    id: laps.id, sessionId: laps.sessionId, lapNumber: laps.lapNumber, lapTime: laps.lapTime,
    isValid: laps.isValid, createdAt: laps.createdAt, gameId: sessions.gameId,
    ownership: sessions.ownership, carId: sessions.carId, trackId: sessions.trackId,
  }).from(laps).innerJoin(sessions, eq(laps.sessionId, sessions.id)).where(inArray(laps.sessionId, sessionIds)).all();
  const sourceLaps = rows.map((row) => asLap(row!));
  const sourceSessions = (await db.select().from(sessions).where(inArray(sessions.id, sessionIds)).all()) as unknown as SessionMeta[];
  const oracle = reduceDashboard(sourceLaps, sourceSessions, isolatedRequest);
  const actual = await getDashboard(isolatedRequest);
  expect(actual.coverage.status).toBe("pending");
  expect(actual.coverage.metadataComplete).toBe(true);
  expect(actual.totals).toMatchObject({
    laps: oracle.totals.laps, positiveLaps: oracle.totals.positiveLaps, validLaps: oracle.totals.validLaps,
    drivenSeconds: oracle.totals.drivenSeconds, validSeconds: oracle.totals.validSeconds,
    bestLapSeconds: oracle.totals.bestLapSeconds, averageLapSeconds: oracle.totals.averageLapSeconds,
    sessions: oracle.totals.sessions, tracks: oracle.totals.tracks, cars: oracle.totals.cars,
  });
  expect(actual.cards.acc).toMatchObject(oracle.cards.acc);
  expect(actual.cards.iracing).toMatchObject(oracle.cards.iracing);
});

test("source oracle includes target-game laps beyond cap; dashboard reports oversized fallback pending", async () => {
  await addSessionsWithLaps([
    ...Array.from({ length: 205 }, (_, index) => {
      const createdAt = `2026-02-${String(index % 27 + 1).padStart(2, "0")}T12:00:00.000Z`;
      return {
        gameId: "acc" as GameId, createdAt,
        laps: [{ lapNumber: 1, lapTime: 90 + (index % 10), isValid: index % 4 !== 0, createdAt }],
      };
    }),
    ...Array.from({ length: 200 }, (_, index) => {
      const createdAt = "2026-02-28T12:00:00.000Z";
      return {
        gameId: "iracing" as GameId, createdAt,
        laps: [{ lapNumber: 1, lapTime: 100 + index, isValid: true, createdAt }],
      };
    }),
  ]);

  const from = "2026-02-01T00:00:00.000Z";
  const to = "2026-03-01T00:00:00.000Z";
  const where = sql`${sessions.gameId} = ${"acc"} AND ${sessions.ownership} = 'mine' AND ${laps.createdAt} >= ${from} AND ${laps.createdAt} < ${to}`;
  const oracle = await db.select({
    laps: sql<number>`count(*)`,
    positiveLaps: sql<number>`sum(CASE WHEN ${laps.lapTime} > 0 THEN 1 ELSE 0 END)`,
    validLaps: sql<number>`sum(CASE WHEN ${laps.isValid} = 1 AND ${laps.lapTime} > 0 THEN 1 ELSE 0 END)`,
    drivenSeconds: sql<number>`sum(CASE WHEN ${laps.lapTime} > 0 THEN ${laps.lapTime} ELSE 0 END)`,
    validSeconds: sql<number>`sum(CASE WHEN ${laps.isValid} = 1 AND ${laps.lapTime} > 0 THEN ${laps.lapTime} ELSE 0 END)`,
    bestLapSeconds: sql<number>`min(CASE WHEN ${laps.isValid} = 1 AND ${laps.lapTime} > 0 THEN ${laps.lapTime} END)`,
    sessions: sql<number>`count(DISTINCT ${sessions.id})`,
    tracks: sql<number>`count(DISTINCT ${sessions.trackId})`,
    cars: sql<number>`count(DISTINCT ${sessions.carId})`,
  }).from(laps).innerJoin(sessions, eq(laps.sessionId, sessions.id)).where(where).get();
  const sourceRows = await db.select({
    id: laps.id, sessionId: laps.sessionId, lapNumber: laps.lapNumber, lapTime: laps.lapTime,
    isValid: laps.isValid, createdAt: laps.createdAt, gameId: sessions.gameId,
    ownership: sessions.ownership, carId: sessions.carId, trackId: sessions.trackId,
  }).from(laps).innerJoin(sessions, eq(laps.sessionId, sessions.id)).where(where).all();
  const shared = reduceDashboardLaps(sourceRows.map((row) => asLap(row!)), { ...request, from, to, gameId: "acc" as GameId });
  expect(oracle).toMatchObject({ laps: 205, positiveLaps: 205, validLaps: 153, sessions: 205, tracks: 1, cars: 1 });
  expect(shared).toMatchObject({
    laps: oracle!.laps, positiveLaps: oracle!.positiveLaps, validLaps: oracle!.validLaps,
    drivenSeconds: oracle!.drivenSeconds, validSeconds: oracle!.validSeconds,
    bestLapSeconds: oracle!.bestLapSeconds, averageLapSeconds: oracle!.validSeconds / oracle!.validLaps,
    sessions: oracle!.sessions, tracks: oracle!.tracks, cars: oracle!.cars,
  });
  const actual = await getDashboard({ ...request, from, to, gameId: "acc" as GameId });
  expect(actual.coverage.status).toBe("pending");
  expect(actual.coverage.metadataComplete).toBe(false);
  expect(actual.coverage.pendingSessions).toBe(205);
  expect(actual.totals.laps).toBe(0);
});
test("SQL ownership transitions change eligible source rows exactly", async () => {
  const sessionId = await addSession("acc" as GameId, request.from, "others");
  await addLap(sessionId, 1, 90);
  const countMineRows = async () => db.select({ count: sql<number>`count(*)` })
    .from(laps).innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .where(sql`${sessions.id} = ${sessionId} AND ${sessions.ownership} = 'mine'`).get();
  expect((await countMineRows())?.count).toBe(0);
  await db.update(sessions).set({ ownership: "mine" }).where(eq(sessions.id, sessionId));
  expect((await countMineRows())?.count).toBe(1);
  await db.update(sessions).set({ ownership: "others" }).where(eq(sessions.id, sessionId));
  expect((await countMineRows())?.count).toBe(0);
});

test("dashboard preserves exact native IDs, groups by UTC day, and retains tiny deviations", () => {
  expect(["mine", "others", null, undefined, "unknown"].map(isDashboardOwned)).toEqual([true, false, false, false, false]);
  expect(dashboardTrackIdentity("lmu" as GameId, "track-α")).toBe('["lmu","track-α"]');
  expect(dashboardTrackIdentity("acc" as GameId, "8")).not.toBe(dashboardTrackIdentity("iracing" as GameId, "8"));
  expect(dashboardCarIdentity("acc" as GameId, null)).toBeNull();
  expect(dashboardCarIdentity("acc" as GameId, "-1")).toBeNull();
  expect(dashboardCarIdentity("acc" as GameId, "")).toBeNull();
  expect(dashboardCarIdentity("acc" as GameId, "0")).toBe('["acc","0"]');
});

test("reducer counts recorded zero-time laps, excludes non-mine, and separates positive from valid", () => {
  const facts = reduceDashboardLaps([
    baseLap({ lapTime: 0, isValid: false }),
    baseLap({ id: 2, sessionId: 2, lapTime: 91, isValid: true, ownership: "others" }),
    baseLap({ id: 3, sessionId: 3, ownership: "unknown" as "mine" }),
    baseLap({ id: 4, sessionId: 4, ownership: undefined }),
    baseLap({ id: 5, sessionId: 5, ownership: null as unknown as "mine" }),
  ], request);
  expect(facts).toMatchObject({
    laps: 1, positiveLaps: 0, validLaps: 0, drivenSeconds: 0, validSeconds: 0,
    bestLapSeconds: null, averageLapSeconds: null, tracks: 1, cars: 1, sessions: 1,
  });
});

test("favorite aggregation canonicalizes numeric native IDs and excludes incomplete laps", () => {
  const result = reduceDashboard([
    baseLap({ lapTime: 90, invalidReason: "incomplete" }),
    baseLap({ id: 2, lapNumber: 2, trackId: "8", lapTime: 100 }),
  ], [baseSession(), baseSession({ id: 2 })], request, { trackLengthsMeters: { "acc:8": 5 } });
  expect(result.trackDistribution).toMatchObject({
    totalSeconds: 190, topFive: [{ gameId: "acc", identity: "8", seconds: 190 }],
  });
  expect(result.favouriteTrack).toMatchObject({
    nativeId: "8", seconds: 100, laps: 1, sessions: 2, distanceMeters: 5, distanceLaps: 1,
  });
  expect(result.favouriteCar).toMatchObject({ gameId: "acc", nativeId: "7", distanceMeters: 5, distanceLaps: 1 });
});

test("favourite tie ranking preserves lap-count precedence", () => {
  const result = reduceDashboard([
    baseLap({ lapTime: 50 }),
    baseLap({ id: 2, sessionId: 2, lapNumber: 2, lapTime: 50 }),
    baseLap({ id: 3, sessionId: 3, trackId: "9", lapTime: 100 }),
  ], [baseSession(), baseSession({ id: 2 }), baseSession({ id: 3, trackId: "9" })], request);
  expect(result.favouriteTrack).toMatchObject({ nativeId: "8", seconds: 100, laps: 2 });
});

test("consistency uses valid same-context laps and podium evidence distinguishes zero from absent", () => {
  const consistent = reduceDashboard([
    baseLap({ lapTime: 90 }), baseLap({ id: 2, lapNumber: 2, lapTime: 92 }),
    baseLap({ id: 3, sessionId: 2, lapTime: 10 }), baseLap({ id: 4, sessionId: 2, lapNumber: 2, lapTime: 14 }),
    baseLap({ id: 5, sessionId: 2, lapNumber: 3, lapTime: 14 }), baseLap({ id: 6, sessionId: 2, lapNumber: 4, lapTime: 14 }),
    baseLap({ id: 7, sessionId: 2, lapNumber: 5, lapTime: 14 }),
  ], [baseSession(), baseSession({ id: 2 })], request);
  expect(consistent.consistency).toMatchObject({ sessions: 2, averageStandardDeviation: 1.3 });
  const noEvidence = reduceDashboard([baseLap()], [baseSession()], request);
  expect(noEvidence.favouriteTrack?.podiums).toBeNull();
  const confirmedOutsidePodium = reduceDashboard([baseLap()], [baseSession({
    resultOutcomeStatus: "confirmed", resultClassification: "finished", finishingPosition: 4,
  })], request);
  expect(confirmedOutsidePodium.podiums).toMatchObject({ total: 0, available: true });
  expect(confirmedOutsidePodium.favouriteTrack?.podiums).toBe(0);
});
test("full reducer matches independent reference facts across dashboard aggregates", () => {
  const laps = [
    baseLap(),
    baseLap({ id: 2, sessionId: 2, gameId: "iracing" as GameId, lapTime: 100 }),
    baseLap({ id: 3, sessionId: 3, ownership: "others" }),
    baseLap({ id: 4, sessionId: 4, ownership: "unknown" as "mine" }),
  ];
  const sessions = [
    baseSession({ elapsedSeconds: 120, sessionType: "race", resultOutcomeStatus: "confirmed", resultClassification: "finished", finishingPosition: 1 }),
    baseSession({ id: 2, gameId: "iracing" as GameId, elapsedSeconds: 80, sessionType: "practice" }),
  ];
  const response = reduceDashboard(laps, sessions, request);
  const expected = referenceDashboardFacts(laps, sessions, request);
  expect(response.totals).toMatchObject({ laps: 2, drivenSeconds: 190, sessions: 2 });
  expect(response.cards.acc).toEqual({ laps: 1, drivenSeconds: 90 });
  expect(response.cards.iracing).toEqual({ laps: 1, drivenSeconds: 100 });
  expect(response.trackDistribution.topFive.map(({ gameId, identity, seconds }) => ({ gameId, identity, seconds }))).toEqual(expected.distribution);
  const favouriteProjection = (value: typeof response.favouriteTrack) => value && ({
    gameId: value.gameId, nativeId: value.nativeId, identity: value.identity, seconds: value.seconds,
    laps: value.laps, sessions: value.sessions, distanceMeters: value.distanceMeters, podiums: value.podiums,
  });
  const favouriteExpected = (value: typeof expected.favouriteTrack) => value && ({
    gameId: value.gameId, nativeId: value.nativeId, identity: value.identity, seconds: value.seconds,
    laps: value.laps, sessions: value.sessions.size, distanceMeters: value.distanceLaps ? value.distanceMeters : null,
    podiums: value.hasEvidence ? value.podiums : null,
  });
  expect(favouriteProjection(response.favouriteTrack)).toEqual(favouriteExpected(expected.favouriteTrack));
  expect(favouriteProjection(response.favouriteCar)).toEqual(favouriteExpected(expected.favouriteCar));
  expect(response.consistency).toMatchObject({ sessions: expected.consistency.length, averageStandardDeviation: null });
  expect(response.sessionTypes.shares.map(({ kind, seconds }) => ({ kind, seconds }))).toEqual(
    (Object.entries(expected.sessionTypes.types) as [DashboardSessionType, number][]).map(([kind, seconds]) => ({ kind, seconds })),
  );
  expect(response.sessionTypes).toMatchObject({
    totalSeconds: Object.values(expected.sessionTypes.types).reduce((sum, value) => sum + value, 0),
    sessionsWithDuration: expected.sessionTypes.sessionsWithDuration,
    sessionsWithoutDuration: expected.sessionTypes.sessionsWithoutDuration,
  });
  expect(response.podiums).toMatchObject({
    first: expected.podiums.first, second: expected.podiums.second, third: expected.podiums.third,
    available: expected.podiums.available,
  });
  expect(response.calendar.map(({ day, validLaps, positiveLaps, drivenSeconds, podiums }) =>
    ({ day, validLaps, positiveLaps, drivenSeconds, podiums }))).toEqual(expected.calendar);
});

test("half-open UTC boundaries bucket by fixed UTC days, including DST transition dates", () => {
  const from = "2026-03-08T00:00:00.000Z";
  const to = "2026-03-10T00:00:00.000Z";
  expect(isInDashboardInterval("2026-03-07T23:59:59.999Z", from, to)).toBe(false);
  expect(isInDashboardInterval(from, from, to)).toBe(true);
  expect(isInDashboardInterval("2026-03-08 00:00:00", from, to)).toBe(true);
  expect(isInDashboardInterval("2026-03-08T00:00:00-00:00", from, to)).toBe(true);
  expect(isInDashboardInterval(to, from, to)).toBe(false);
  const response = reduceDashboard([
    baseLap({ createdAt: "2026-03-08T23:59:59.999Z" }),
    baseLap({ id: 2, createdAt: "2026-03-09T00:00:00.000Z" }),
  ], [], { from, to });
  expect(response.calendar.map(({ day, from: bucketFrom, to: bucketTo }) => [day, new Date(bucketFrom).toISOString(), new Date(bucketTo).toISOString()])).toEqual([
    ["2026-03-08", from, "2026-03-09T00:00:00.000Z"],
    ["2026-03-09", "2026-03-09T00:00:00.000Z", to],
  ]);
  expect(response.calendar[0]).toMatchObject({ day: "2026-03-08", validLaps: 1 });
  expect(response.calendar[1]).toMatchObject({ day: "2026-03-09", validLaps: 1 });
  expect(Date.parse("2026-03-09T00:00:00.000Z") - Date.parse(from)).toBe(24 * 60 * 60 * 1000);
  expect(validateDashboardRequest({ from, to })).toBe(true);
});
test("actual dashboard reducer leaves others-only source facts empty", () => {
  const noRowsRequest = {
    ...request, from: "2026-06-01T00:00:00.000Z", to: "2026-06-02T00:00:00.000Z",
    gameId: "acc" as GameId,
  };
  const response = reduceDashboard(
    [baseLap({ ownership: "others" })],
    [baseSession({ ownership: "others" })],
    noRowsRequest,
  );
  expect(response.totals).toMatchObject({ laps: 0, positiveLaps: 0, validLaps: 0, drivenSeconds: 0, sessions: 0 });
  expect(response.cards.acc).toEqual({ laps: 0, drivenSeconds: 0 });
  expect(response.trackDistribution).toMatchObject({ totalSeconds: 0, topFive: [], othersSeconds: 0, othersCount: 0 });
  expect(response.favouriteTrack).toBeNull();
  expect(response.favouriteCar).toBeNull();
  expect(response.podiums).toMatchObject({ total: 0, available: false });
  expect(response.recentSessions).toEqual([]);
  expect(response.latestRecapSessionId).toBeNull();
  expect(response.calendar.map(({ day, validLaps, positiveLaps, drivenSeconds, podiums }) =>
    ({ day, validLaps, positiveLaps, drivenSeconds, podiums }))).toEqual([
    { day: "2026-06-01", validLaps: 0, positiveLaps: 0, drivenSeconds: 0, podiums: 0 },
  ]);
});

test("recent ordering and recap lookup exclude unknown ownership before limiting", () => {
  const rows = Array.from({ length: 12 }, (_, index) => baseSession({
    id: index + 1,
    createdAt: new Date(Date.parse(request.to) - (index + 1) * 60_000).toISOString(),
    ownership: index < 2 ? "unknown" as "mine" : "mine",
  }));
  const recent = selectDashboardRecentSessions(rows, { ...request, gameId: "acc" as GameId });
  expect(recent).toHaveLength(10);
  expect(recent.map(({ id }) => id)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  expect(recent[0]).not.toHaveProperty("ownership");
  expect(isDashboardRecapEligible({ ownership: "mine", gameId: "acc" as GameId }, "acc" as GameId)).toBe(true);
  expect(isDashboardRecapEligible({ ownership: "others", gameId: "acc" as GameId }, "acc" as GameId)).toBe(false);
});

test("recap history requires compatible exact-mine sessions and matching sector evidence", () => {
  const current = { sessionId: 1, gameId: "acc" as GameId, carId: "7", trackId: "8", sectorLayoutKey: "layout-v1", sectorCount: 3 };
  const currentLap = baseLap({ lapTime: 70, sectorTimes: [20, 20, 30] });
  const differentLayoutLap = baseLap({ id: 4, sessionId: 5, lapTime: 60, sectorTimes: [20, 20, 20] });
  const sessions = [
    baseSession({ id: 1 }), baseSession({ id: 2 }), baseSession({ id: 3, ownership: "others" }),
    baseSession({ id: 4, trackId: "9" }), baseSession({ id: 5 }),
  ];
  const laps = [
    currentLap,
    baseLap({ id: 2, sessionId: 2, lapTime: 91, sectorTimes: [30, 31, 30] }),
    baseLap({ id: 3, sessionId: 3, lapTime: 80, sectorTimes: [20, 20, 20] }),
    baseLap({ id: 4, sessionId: 4, lapTime: 82, sectorTimes: [20, 20, 20] }),
    differentLayoutLap,
  ];
  const layouts: Readonly<Record<number, string | null>> = {
    2: "layout-v1", 3: "layout-v1", 4: "layout-v1", 5: "layout-v2",
  };
  const recapSessionIds = new Set(sessions.filter((session) =>
    session.id !== current.sessionId && session.ownership === "mine" && session.gameId === current.gameId
      && session.carId === current.carId && session.trackId === current.trackId,
  ).map(({ id }) => id));
  const recapLaps = laps.filter((lap) => recapSessionIds.has(lap.sessionId) && lap.gameId === current.gameId
    && lap.ownership === "mine" && lap.isValid && Number.isFinite(lap.lapTime) && lap.lapTime > 0);
  const referenceBestLap = recapLaps.length ? Math.min(...recapLaps.map(({ lapTime }) => lapTime)) : null;
  const sectorLaps = recapLaps.filter((lap) => layouts[lap.sessionId] === current.sectorLayoutKey
    && lap.sectorTimes?.length === current.sectorCount && lap.sectorTimes.every((time) => Number.isFinite(time) && time > 0));
  const referenceBestSectors = current.sectorLayoutKey && sectorLaps.length
    ? Array.from({ length: current.sectorCount }, (_, index) => Math.min(...sectorLaps.map((lap) => lap.sectorTimes![index]!)))
    : null;
  const history = reduceDashboardRecapHistory(current, sessions, laps, layouts);
  expect(history).toEqual({ bestLapSeconds: referenceBestLap, bestSectorSeconds: referenceBestSectors });
  expect(history).toEqual({ bestLapSeconds: 60, bestSectorSeconds: [30, 31, 30] });
  expect(reduceDashboardRecapHistory({ ...current, sectorLayoutKey: null }, [baseSession({ id: 2 })], [baseLap({ sessionId: 2, sectorTimes: [30, 31, 30] })], { 2: "layout-v1" }))
    .toEqual({ bestLapSeconds: 90, bestSectorSeconds: null });

});

test("dashboard distinguishes unknown from confirmed zero session duration", () => {
  const response = reduceDashboard([], [
    baseSession({ id: 1, elapsedSeconds: null }),
    baseSession({ id: 2, elapsedSeconds: 0 }),
  ], request);
  expect(response.sessionTypes.sessionsWithDuration).toBe(1);
  expect(response.sessionTypes.sessionsWithoutDuration).toBe(1);
  expect(response.sessionTypes.totalSeconds).toBe(0);
});

const sprintShootoutVariants = ["sprint-shootout-1", "short-sprint-shootout", "one-shot-sprint-shootout"];

test("sprint-shootout variants count as qualifying in shared dashboard reducer", () => {
  const reducerSessions = sprintShootoutVariants.map((sessionType, index) => baseSession({
    id: index + 1, elapsedSeconds: (index + 1) * 10, sessionType,
  }));
  const reduced = reduceDashboard([], reducerSessions, request);
  expect(reduced.sessionTypes.shares).toEqual([
    { kind: "practice", seconds: 0, share: 0 },
    { kind: "qualifying", seconds: 60, share: 1 },
    { kind: "race", seconds: 0, share: 0 },
    { kind: "unknown", seconds: 0, share: 0 },
  ]);
  expect(reduced.sessionTypes.unknownSeconds).toBe(0);
});

test("sprint-shootout variants count as qualifying in persisted dashboard SQL", async () => {
  for (const [index, sessionType] of sprintShootoutVariants.entries()) {
    const createdAt = `2026-06-01T12:0${index}:00.000Z`;
    const sessionId = await addSession("acc" as GameId, createdAt);
    await addLap(sessionId, 1, 90 + index, true, createdAt);
    await db.update(sessions).set({ sessionType }).where(eq(sessions.id, sessionId)).run();
    const candidate = await prepareDashboardPublicationCandidate(sessionId);
    if (!candidate || !(await publishDashboardSession(candidate, {
      sourceRevision: candidate.sourceRevision,
      captureRevision: `sprint-shootout-${index}`,
      duration: { status: "available", elapsedSeconds: (index + 1) * 10 },
      sectorLayout: null,
      weather: { status: "unavailable", revision: null, conditions: null },
      trackLengthMeters: null,
      sourceSectorStarts: null,
    }))) throw new Error(`Failed to publish dashboard facts for ${sessionId}`);
  }
  const persisted = await getDashboard({ from: "2026-06-01T00:00:00.000Z", to: "2026-06-02T00:00:00.000Z", gameId: "acc" as GameId });
  expect(persisted.sessionTypes).toMatchObject({
    totalSeconds: 60, unknownSeconds: 0, sessionsWithDuration: 3, sessionsWithoutDuration: 0,
  });
  expect(persisted.sessionTypes.shares).toEqual([
    { kind: "practice", seconds: 0, share: 0 },
    { kind: "qualifying", seconds: 60, share: 1 },
    { kind: "race", seconds: 0, share: 0 },
    { kind: "unknown", seconds: 0, share: 0 },
  ]);
});

test("favourite track counts AC Evo free-roam laps under their Time Attack route", async () => {
  const world = AC_EVO_FREE_ROAM_MAPS[0]!;
  const period: DashboardRequest = { from: "2026-11-01T00:00:00.000Z", to: "2026-11-02T00:00:00.000Z", gameId: "ac-evo" as GameId };
  const [first, second] = getAllAcEvoFreeRoamRoutes(world).slice(0, 2);
  const sessionId = await addSession("ac-evo" as GameId, "2026-11-01T10:00:00.000Z", "mine", 7, world.id);
  for (const [index, [route, time]] of ([[first!, 100], [first!, 110], [second!, 150]] as const).entries()) {
    const inserted = await db.insert(laps).values({ sessionId, lapNumber: index + 1, lapTime: time, isValid: true, createdAt: "2026-11-01 10:05:00" }).returning({ id: laps.id }).get();
    await db.insert(timeAttackRuns).values({ lapId: inserted.id, map: world.key, routeId: route.id, splitsMs: "[]" }).run();
  }
  const candidate = await prepareDashboardPublicationCandidate(sessionId);
  if (!candidate || !(await publishDashboardSession(candidate, {
    sourceRevision: candidate.sourceRevision, captureRevision: `metadata-only-${sessionId}`,
    duration: { status: "unavailable", elapsedSeconds: null }, sectorLayout: null,
    weather: { status: "unavailable", revision: null, conditions: null }, trackLengthMeters: null, sourceSectorStarts: null,
  }, { metadataOnly: true }))) throw new Error("publish failed");

  const response = await getDashboard(period);
  expect(response.favouriteTrack).toMatchObject({
    gameId: "ac-evo", nativeId: world.id, laps: 2, seconds: 210,
    route: { kind: "time-attack", map: world.key, routeId: first!.id, routeName: first!.name },
  });
});

async function publishWithTrackLength(sessionId: number, trackLengthMeters: number | null) {
  const candidate = await prepareDashboardPublicationCandidate(sessionId);
  if (!candidate || !(await publishDashboardSession(candidate, {
    sourceRevision: candidate.sourceRevision, captureRevision: `length-${sessionId}-${candidate.sourceRevision}`,
    duration: { status: "unavailable", elapsedSeconds: null }, sectorLayout: null,
    weather: { status: "unavailable", revision: null, conditions: null }, trackLengthMeters, sourceSectorStarts: null,
  }))) throw new Error(`Failed to publish ${sessionId}`);
}

async function readReducerSource(sessionIds: number[]): Promise<{ laps: LapMeta[]; sessions: SessionMeta[] }> {
  const lapRows = await db.select({
    id: laps.id, sessionId: laps.sessionId, lapNumber: laps.lapNumber, lapTime: laps.lapTime,
    isValid: laps.isValid, classification: laps.classification, createdAt: laps.createdAt, gameId: sessions.gameId,
    ownership: sessions.ownership, carId: sessions.carId, trackId: sessions.trackId,
  }).from(laps).innerJoin(sessions, eq(laps.sessionId, sessions.id)).where(inArray(laps.sessionId, sessionIds)).all();
  const sessionRows = await db.select({
    id: sessions.id, gameId: sessions.gameId, ownership: sessions.ownership, createdAt: sessions.createdAt,
    carId: sessions.carId, trackId: sessions.trackId, sessionType: sessions.sessionType,
    resultOutcomeStatus: sessionResults.outcomeStatus, resultClassification: sessionResults.classification,
    finishingPosition: sessionResults.finishingPosition,
  }).from(sessions).leftJoin(sessionResults, eq(sessionResults.sessionId, sessions.id)).where(inArray(sessions.id, sessionIds)).all();
  return {
    laps: lapRows.map(asLap),
    sessions: sessionRows.map((row) => baseSession({
      ...row, gameId: parseGameId(row.gameId), ownership: row.ownership === "mine" ? "mine" : "others", sessionType: row.sessionType ?? undefined,
    })),
  };
}

const GT7: GameId = "gt7";

test("home dashboard fields match hand-computed facts for published, dirty, and reduced sources", async () => {
  const period: DashboardRequest = { from: "2097-06-10T00:00:00.000Z", to: "2097-06-17T00:00:00.000Z", gameId: GT7 };
  const history = await addSession(GT7, "2097-05-01T10:00:00.000Z", "mine", "pb-car-1", "pb-track-a");
  await addLap(history, 1, 100, true, "2097-05-01T10:05:00.000Z");
  await addLap(history, 2, 95, false, "2097-05-01T10:06:00.000Z");
  const tieHistory = await addSession(GT7, "2097-05-02T10:00:00.000Z", "mine", "pb-car-1", "pb-track-c");
  await addLap(tieHistory, 1, 70, true, "2097-05-02T10:05:00.000Z");
  const race = await addSession(GT7, "2097-06-11T10:00:00.000Z", "mine", "pb-car-1", "pb-track-a");
  await addLap(race, 1, 99, true, "2097-06-11T10:05:00.000Z");
  await addLap(race, 2, 98, false, "2097-06-11T10:06:00.000Z");
  await addLap(race, 3, 0, false, "2097-06-11T10:07:00.000Z");
  const unknownLength = await addSession(GT7, "2097-06-12T10:00:00.000Z", "mine", "pb-car-2", "pb-track-b");
  await addLap(unknownLength, 1, 80, true, "2097-06-12T10:05:00.000Z");
  const tie = await addSession(GT7, "2097-06-13T10:00:00.000Z", "mine", "pb-car-1", "pb-track-c");
  await addLap(tie, 1, 70, true, "2097-06-13T10:05:00.000Z");
  const newest = await addSession(GT7, "2097-06-20T10:00:00.000Z", "mine", "pb-car-2", "pb-track-a");
  await addLap(newest, 1, 90, true, "2097-06-20T10:05:00.000Z");
  const otherDriver = await addSession(GT7, "2097-06-21T10:00:00.000Z", "others", "pb-car-1", "pb-track-a");
  await addLap(otherDriver, 1, 50, true, "2097-05-03T10:05:00.000Z");
  await addLap(otherDriver, 2, 51, true, "2097-06-12T10:05:00.000Z");
  await db.update(sessions).set({ sessionType: "race" }).where(inArray(sessions.id, [race, unknownLength])).run();
  for (const [sessionId, outcome, position] of [[race, "confirmed", 4], [unknownLength, "provisional", 1]] as const) {
    await client.execute({
      sql: "INSERT INTO session_results(session_id,session_type,outcome_status,classification,finishing_position) VALUES (?,'race',?,'finished',?)",
      args: [sessionId, outcome, position],
    });
  }
  const owned = [[history, 5000], [tieHistory, 3000], [race, 5000], [unknownLength, null], [tie, 3000], [newest, 5000]] as const;
  for (const [sessionId, length] of owned) await publishWithTrackLength(sessionId, length);

  const actual = await getDashboard(period);
  expect(actual.coverage).toMatchObject({ status: "complete", metadataComplete: true });
  expect(actual.totals).toMatchObject({ laps: 5, drivenSeconds: 347, distanceMeters: 18_000, newPersonalBests: 2 });
  expect(actual.recentSessions.map(({ id, finishingPosition, isPersonalBest }) => [id, finishingPosition, isPersonalBest]))
    .toEqual([[tie, null, false], [unknownLength, null, true], [race, 4, true]]);
  expect(actual.latestSession).toMatchObject({ id: newest, createdAt: "2097-06-20T10:00:00.000Z", lapCount: 1, laps: [{ seconds: 90, isValid: true }], bestLapSeconds: 90, finishingPosition: null, isPersonalBest: true });
  expect(actual.latestRecapSessionId).toBe(newest);
  expect(actual.activity).toHaveLength(112);
  expect(actual.activity[0]!.day).toBe("2097-02-25");
  expect(actual.activity.at(-1)!.day).toBe("2097-06-16");
  expect(actual.activity.filter(({ drivenSeconds }) => drivenSeconds > 0)).toEqual([
    { day: "2097-05-01", drivenSeconds: 195 }, { day: "2097-05-02", drivenSeconds: 70 },
    { day: "2097-06-11", drivenSeconds: 197 }, { day: "2097-06-12", drivenSeconds: 80 }, { day: "2097-06-13", drivenSeconds: 70 },
  ]);
  expect(actual.game).toEqual({
    personalBests: [
      { identity: "pb-track-a", name: null, bestLapSeconds: 90, setAt: "2097-06-20T10:05:00.000Z", lengthMeters: 5000 },
      { identity: "pb-track-c", name: null, bestLapSeconds: 70, setAt: "2097-05-02T10:05:00.000Z", lengthMeters: 3000 },
      { identity: "pb-track-b", name: null, bestLapSeconds: 80, setAt: "2097-06-12T10:05:00.000Z", lengthMeters: null },
    ],
    cars: [
      { identity: "pb-car-1", name: null, seconds: 267, laps: 4, distanceMeters: 18_000, share: 267 / 347 },
      { identity: "pb-car-2", name: null, seconds: 80, laps: 1, distanceMeters: null, share: 80 / 347 },
    ],
  });

  const source = await readReducerSource([...owned.map(([id]) => id), otherDriver]);
  const reduced = reduceDashboard(source.laps, source.sessions, period, { trackLengthsMeters: { "gt7:pb-track-a": 5000, "gt7:pb-track-c": 3000 } });
  for (const field of ["totals", "recentSessions", "latestSession", "latestRecapSessionId", "activity", "game"] as const) {
    expect(reduced[field]).toEqual(actual[field]);
  }
  expect(reduceDashboardLaps(source.laps, period, { trackLengthsMeters: { "gt7:pb-track-a": 5000, "gt7:pb-track-c": 3000 } })).toEqual(actual.totals);

  const allGames = await getDashboard({ from: period.from, to: period.to });
  expect(allGames.game).toBeNull();
  expect(allGames.totals).toMatchObject({ distanceMeters: 18_000, newPersonalBests: 2 });

  const empty = await getDashboard({ ...period, from: "2097-06-16T00:00:00.000Z" });
  expect(empty.totals).toMatchObject({ laps: 0, distanceMeters: null, newPersonalBests: 0 });
  expect(empty.recentSessions).toEqual([]);
  expect(empty.latestSession).toEqual(actual.latestSession);
  expect(empty.activity).toEqual(actual.activity);
  expect(empty.game).toEqual({ personalBests: actual.game!.personalBests, cars: [] });

  await client.execute({ sql: "UPDATE laps SET lap_time=94 WHERE session_id=? AND lap_number=1", args: [history] });
  await client.execute({ sql: "UPDATE laps SET lap_time=60 WHERE session_id=? AND lap_number=1", args: [tie] });
  const dirty = await getDashboard(period);
  const dirtySource = await readReducerSource([...owned.map(([id]) => id), otherDriver]);
  const dirtyReduced = reduceDashboard(dirtySource.laps, dirtySource.sessions, period, { trackLengthsMeters: { "gt7:pb-track-a": 5000, "gt7:pb-track-c": 3000 } });
  expect(dirty.coverage.status).toBe("pending");
  expect(dirty.totals).toMatchObject({ laps: 5, distanceMeters: 18_000, newPersonalBests: 2 });
  expect(dirty.game!.personalBests.find(({ identity }) => identity === "pb-track-c")).toMatchObject({ bestLapSeconds: 60, setAt: "2097-06-13T10:05:00.000Z" });
  expect(dirty.recentSessions.map(({ id, isPersonalBest }) => [id, isPersonalBest])).toEqual([[tie, true], [unknownLength, true], [race, false]]);
  for (const field of ["totals", "recentSessions", "latestSession", "activity", "game"] as const) expect(dirty[field]).toEqual(dirtyReduced[field]);
});

test("new personal bests split a session that straddles the period start", async () => {
  const period: DashboardRequest = { from: "2097-07-02T00:00:00.000Z", to: "2097-07-03T00:00:00.000Z", gameId: GT7 };
  const sessionId = await addSession(GT7, "2097-07-01T23:50:00.000Z", "mine", "pb-car-1", "pb-track-a");
  await addLap(sessionId, 1, 100, true, "2097-07-01T23:55:00.000Z");
  await addLap(sessionId, 2, 99, true, "2097-07-02T00:05:00.000Z");
  await addLap(sessionId, 3, 98, true, "2097-07-03T00:05:00.000Z");
  await publishWithTrackLength(sessionId, 5000);
  expect((await getDashboard(period)).totals).toMatchObject({ laps: 1, newPersonalBests: 1, distanceMeters: 5000 });
  await client.execute({ sql: "UPDATE laps SET lap_time=99 WHERE session_id=? AND lap_number=1", args: [sessionId] });
  expect((await getDashboard(period)).totals.newPersonalBests).toBe(0);
  await publishWithTrackLength(sessionId, 5000);
  expect((await getDashboard(period)).totals.newPersonalBests).toBe(0);
});

test("free-roam routes keep their own bests, distance, and latest run", async () => {
  const world = AC_EVO_FREE_ROAM_MAPS[0]!;
  const [first, second] = getAllAcEvoFreeRoamRoutes(world).slice(-2);
  const period: DashboardRequest = { from: "2097-08-01T00:00:00.000Z", to: "2097-08-02T00:00:00.000Z", gameId: "ac-evo" };
  const earlier = await addSession("ac-evo", "2097-07-20T10:00:00.000Z", "mine", "free-roam-car", world.id);
  const visit = await addSession("ac-evo", "2097-08-01T10:00:00.000Z", "mine", "free-roam-car", world.id);
  const drives = [
    { sessionId: earlier, route: first!, lapTime: 120, isValid: true, createdAt: "2097-07-20T10:05:00.000Z" },
    { sessionId: visit, route: first!, lapTime: 110, isValid: true, createdAt: "2097-08-01T10:05:00.000Z" },
    { sessionId: visit, route: first!, lapTime: 100, isValid: false, createdAt: "2097-08-01T10:08:00.000Z" },
    { sessionId: visit, route: second!, lapTime: 150, isValid: true, createdAt: "2097-08-01T10:12:00.000Z" },
    { sessionId: visit, route: null, lapTime: 300, isValid: true, createdAt: "2097-08-01T10:20:00.000Z" },
  ];
  const routeByLap = new Map<number, typeof first>();
  for (const [index, { route, ...lap }] of drives.entries()) {
    const inserted = await db.insert(laps).values({ ...lap, lapNumber: index + 1 }).returning({ id: laps.id }).get();
    if (!route) continue;
    routeByLap.set(inserted.id, route);
    await db.insert(timeAttackRuns).values({ lapId: inserted.id, map: world.key, routeId: route.id, splitsMs: "[]" }).run();
  }
  for (const sessionId of [earlier, visit]) await publishWithTrackLength(sessionId, null);

  const actual = await getDashboard(period);
  const firstLength = timeAttackRouteFacts(first!).lengthM, secondLength = timeAttackRouteFacts(second!).lengthM;
  expect(actual.totals).toMatchObject({ laps: 4, newPersonalBests: 3 });
  expect(actual.totals.distanceMeters).toBeCloseTo(2 * firstLength + secondLength, 6);
  expect(actual.latestSession).toMatchObject({ id: visit, createdAt: "2097-08-01T10:12:00.000Z", lapCount: 1, bestLapSeconds: 150, run: { routeId: second!.id } });
  expect(actual.latestRecapSessionId).toBe(visit);
  const bests = actual.game!.personalBests.filter(({ setAt }) => setAt.startsWith("2097-"));
  expect(bests.map(({ identity, bestLapSeconds, setAt, route }) => ({ identity, bestLapSeconds, setAt, routeId: route?.routeId }))).toEqual([
    { identity: world.id, bestLapSeconds: 110, setAt: "2097-08-01T10:05:00.000Z", routeId: first!.id },
    { identity: world.id, bestLapSeconds: 300, setAt: "2097-08-01T10:20:00.000Z", routeId: undefined },
    { identity: world.id, bestLapSeconds: 150, setAt: "2097-08-01T10:12:00.000Z", routeId: second!.id },
  ]);
  expect(bests[0]!.lengthMeters).toBeCloseTo(firstLength, 6);
  expect(actual.game!.cars).toMatchObject([{ identity: "free-roam-car", seconds: 660, laps: 4, share: 1 }]);
  expect(actual.game!.cars[0]!.distanceMeters).toBeCloseTo(2 * firstLength + secondLength, 6);

  const source = await readReducerSource([earlier, visit]);
  const reduced = reduceDashboard(source.laps.map((lap) => {
    const route = routeByLap.get(lap.id);
    return route ? { ...lap, freeRoamRun: { kind: "time-attack" as const, map: world.key, routeId: route.id, routeName: route.name, checkpointsMs: [] } } : lap;
  }), source.sessions, period, { routeLengthsMeters: { [`${world.key}:${first!.id}`]: firstLength, [`${world.key}:${second!.id}`]: secondLength } });
  expect(reduced.totals.newPersonalBests).toBe(3);
  expect(reduced.totals.distanceMeters).toBeCloseTo(actual.totals.distanceMeters!, 6);
  expect(reduced.activity).toEqual(actual.activity);
  expect(reduced.game!.personalBests.map(({ bestLapSeconds, setAt, route }) => [bestLapSeconds, setAt, route?.routeId]))
    .toEqual(bests.map(({ bestLapSeconds, setAt, route }) => [bestLapSeconds, setAt, route?.routeId]));
});

test("recent sessions flag the current all-time best per track and car", async () => {
  const period: DashboardRequest = { from: "2097-10-10T00:00:00.000Z", to: "2097-10-20T00:00:00.000Z", gameId: GT7 };
  const drives: Array<{
    name: string; at: string; car: string; track: string; ownership?: SessionOwnership; isPersonalBest: boolean;
    laps: Array<{ lapTime: number; isValid?: boolean; classification?: LapMeta["classification"] }>;
  }> = [
    { name: "before the period", at: "2097-10-01T10:00:00.000Z", car: "pb-car-1", track: "pb-track-d", isPersonalBest: false, laps: [{ lapTime: 101 }] },
    { name: "beaten later", at: "2097-10-10T10:00:00.000Z", car: "pb-car-1", track: "pb-track-d", isPersonalBest: false, laps: [{ lapTime: 100 }] },
    { name: "holder", at: "2097-10-11T10:00:00.000Z", car: "pb-car-1", track: "pb-track-d", isPersonalBest: true, laps: [{ lapTime: 104 }, { lapTime: 99 }] },
    { name: "tie", at: "2097-10-12T10:00:00.000Z", car: "pb-car-1", track: "pb-track-d", isPersonalBest: false, laps: [{ lapTime: 99 }] },
    { name: "faster lap invalid or not at pace", at: "2097-10-13T10:00:00.000Z", car: "pb-car-1", track: "pb-track-d", isPersonalBest: false,
      laps: [{ lapTime: 90, isValid: false }, { lapTime: 91, classification: "out_lap" }, { lapTime: 105 }] },
    { name: "different car", at: "2097-10-14T10:00:00.000Z", car: "pb-car-2", track: "pb-track-d", isPersonalBest: true, laps: [{ lapTime: 110 }] },
    { name: "no valid lap", at: "2097-10-15T10:00:00.000Z", car: "pb-car-3", track: "pb-track-d", isPersonalBest: false, laps: [{ lapTime: 80, isValid: false }] },
    { name: "unknown car", at: "2097-10-16T10:00:00.000Z", car: "", track: "pb-track-d", isPersonalBest: false, laps: [{ lapTime: 85 }] },
    { name: "beaten after the period", at: "2097-10-17T10:00:00.000Z", car: "pb-car-1", track: "pb-track-e", isPersonalBest: false, laps: [{ lapTime: 60 }] },
    { name: "after the period", at: "2097-10-21T10:00:00.000Z", car: "pb-car-1", track: "pb-track-e", isPersonalBest: true, laps: [{ lapTime: 59 }] },
    { name: "other driver", at: "2097-10-11T09:00:00.000Z", car: "pb-car-1", track: "pb-track-d", ownership: "others", isPersonalBest: false, laps: [{ lapTime: 50 }] },
  ];
  const names = new Map<number, string>();
  for (const drive of drives) {
    const sessionId = await addSession(GT7, drive.at, drive.ownership ?? "mine", drive.car, drive.track);
    names.set(sessionId, drive.name);
    await db.insert(laps).values(drive.laps.map((lap, index) => ({
      sessionId, lapNumber: index + 1, lapTime: lap.lapTime, isValid: lap.isValid ?? true, classification: lap.classification ?? null,
      createdAt: new Date(Date.parse(drive.at) + (index + 1) * 120_000).toISOString(),
    }))).run();
  }
  const expected = drives.filter(({ at, ownership }) => ownership !== "others" && at >= period.from && at < period.to)
    .map(({ name, isPersonalBest }) => [name, isPersonalBest]).reverse();
  const flags = (response: DashboardResponse): unknown[][] => response.recentSessions.map(({ id, isPersonalBest }) => [names.get(id), isPersonalBest]);

  const source = await readReducerSource([...names.keys()]);
  const reduced = reduceDashboard(source.laps, source.sessions, period);
  expect(flags(reduced)).toEqual(expected);
  const unpublished = await getDashboard(period);
  expect(flags(unpublished)).toEqual(expected);
  for (const { id, ownership } of source.sessions) if (ownership === "mine") await publishWithTrackLength(id, null);
  const published = await getDashboard(period);
  expect(flags(published)).toEqual(expected);
  for (const response of [reduced, unpublished, published]) {
    expect(names.get(response.latestSession!.id)).toBe("after the period");
    expect(response.latestSession!.isPersonalBest).toBe(true);
  }
  expect(flags(await getDashboard({ from: period.from, to: period.to }))).toEqual(expected);
});

test("free-roam runs hold the best of their own route", async () => {
  const world = AC_EVO_FREE_ROAM_MAPS[0]!;
  const [first, second] = getAllAcEvoFreeRoamRoutes(world).slice(-2);
  const period: DashboardRequest = { from: "2097-11-01T00:00:00.000Z", to: "2097-11-10T00:00:00.000Z", gameId: "ac-evo" };
  const earlier = await addSession("ac-evo", "2097-11-01T10:00:00.000Z", "mine", "pb-roam-car", world.id);
  const later = await addSession("ac-evo", "2097-11-02T10:00:00.000Z", "mine", "pb-roam-car", world.id);
  const drives = [
    { sessionId: earlier, route: first!, lapTime: 120, isValid: true, createdAt: "2097-11-01T10:05:00.000Z", isPersonalBest: true },
    { sessionId: later, route: first!, lapTime: 120, isValid: true, createdAt: "2097-11-02T10:05:00.000Z", isPersonalBest: false },
    { sessionId: later, route: first!, lapTime: 100, isValid: false, createdAt: "2097-11-02T10:10:00.000Z", isPersonalBest: false },
    { sessionId: later, route: second!, lapTime: 150, isValid: true, createdAt: "2097-11-02T10:15:00.000Z", isPersonalBest: true },
    { sessionId: later, route: second!, lapTime: 150, isValid: true, createdAt: "2097-11-02T10:20:00.000Z", isPersonalBest: false },
    { sessionId: later, route: null, lapTime: 90, isValid: true, createdAt: "2097-11-02T10:25:00.000Z", isPersonalBest: null },
  ];
  for (const [index, { route, isPersonalBest: _expected, ...lap }] of drives.entries()) {
    const inserted = await db.insert(laps).values({ ...lap, lapNumber: index + 1 }).returning({ id: laps.id }).get();
    if (route) await db.insert(timeAttackRuns).values({ lapId: inserted.id, map: world.key, routeId: route.id, splitsMs: "[]" }).run();
  }
  const expected = drives.filter(({ route }) => route)
    .map(({ createdAt, isPersonalBest }) => [createdAt, isPersonalBest]).reverse();
  const flags = (response: DashboardResponse): unknown[][] => response.recentSessions.map(({ createdAt, isPersonalBest }) => [createdAt, isPersonalBest]);

  expect(flags(await getDashboard(period))).toEqual(expected);
  for (const sessionId of [earlier, later]) await publishWithTrackLength(sessionId, null);
  const published = await getDashboard(period);
  expect(flags(published)).toEqual(expected);
  expect(published.latestSession).toMatchObject({ id: later, createdAt: "2097-11-02T10:20:00.000Z", isPersonalBest: false });
});

test("reducer flags a free-roam visit by the route of its best lap", () => {
  const run = (routeId: string) => ({ kind: "time-attack" as const, map: "world", routeId, routeName: routeId, checkpointsMs: [] });
  const visit = (id: number, createdAt: string) => baseSession({ id, gameId: "ac-evo", createdAt });
  const lap = (id: number, sessionId: number, routeId: string, lapTime: number) =>
    baseLap({ id, sessionId, gameId: "ac-evo", lapTime, freeRoamRun: run(routeId) });
  const reduced = reduceDashboard(
    [lap(1, 1, "north", 120), lap(2, 2, "north", 120), lap(3, 2, "south", 150), lap(4, 3, "south", 140)],
    [visit(1, "2026-06-01T10:00:00.000Z"), visit(2, "2026-06-02T10:00:00.000Z"), visit(3, "2026-06-03T10:00:00.000Z")],
    { ...request, gameId: "ac-evo" },
  );
  expect(reduced.recentSessions.map(({ id, isPersonalBest }) => [id, isPersonalBest])).toEqual([[3, true], [2, false], [1, true]]);
  expect(reduced.latestSession).toMatchObject({ id: 3, isPersonalBest: true });
});

test("dashboard HTTP names the latest session, personal bests, and cars", async () => {
  const sessionId = await addSession("acc", "2097-09-01T10:00:00.000Z");
  await addLap(sessionId, 1, 9_000, true, "2097-09-01T10:05:00.000Z");
  const response = await dashboardRoutes.request(
    "/api/dashboard?from=2097-09-01T00%3A00%3A00Z&to=2097-09-02T00%3A00%3A00Z", { headers: { "X-Game-Id": "acc" } },
  );
  const dashboard = await response.json() as DashboardResponse;
  expect(dashboard.latestSession?.id).toBe(sessionId);
  expect(dashboard.latestSession?.track.name).toBeTruthy();
  expect(dashboard.latestSession?.track.name).toBe(dashboard.recentSessions[0]!.track.name);
  expect(dashboard.game?.personalBests.find(({ identity }) => identity === "8")?.name).toBe(dashboard.latestSession!.track.name);
  expect(dashboard.game?.cars[0]?.name).toBe(dashboard.latestSession!.car.name);
});
