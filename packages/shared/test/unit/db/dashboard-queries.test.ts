import { expect, test } from "bun:test";
import { type GameId } from "@raceiq/shared/games/ids";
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
  type DashboardSessionType,
} from "@raceiq/shared/racing/sessions/dashboard";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { baseSession, request, sprintShootoutVariants } from "@raceiq/shared/test-support/dashboard-reducer";

const baseLap = (overrides: Partial<LapMeta> = {}): LapMeta => ({
  id: 1, sessionId: 1, lapNumber: 1, lapTime: 90, isValid: true,
  classification: null,
  createdAt: "2026-06-01T12:00:00.000Z", gameId: "acc" as GameId,
  ownership: "mine", carId: "7", trackId: "8",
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

test("favourite ties on time and laps go to the first game, then the first track", () => {
  const result = reduceDashboard([
    baseLap({ gameId: "iracing", trackId: "1" }),
    baseLap({ id: 2, sessionId: 2, trackId: "9" }),
    baseLap({ id: 3, sessionId: 3, trackId: "8" }),
  ], [
    baseSession({ gameId: "iracing", trackId: "1" }), baseSession({ id: 2, trackId: "9" }), baseSession({ id: 3 }),
  ], request);
  expect(result.favouriteTrack).toMatchObject({ gameId: "acc", nativeId: "8", seconds: 90, laps: 1 });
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
