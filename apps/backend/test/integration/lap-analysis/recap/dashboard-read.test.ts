import { afterEach, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import type { GameId } from "@raceiq/shared/games/ids";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { deleteSession, getSessionRecapData } from "@raceiq/backend-core/db/session-queries";
import { prepareDashboardPublicationCandidate, publishDashboardSession } from "@raceiq/backend-core/db/dashboard-summary-queries";
import { telemetryToTrackConditions } from "@raceiq/backend-core/ai/track-conditions";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { getDashboardSessionRecap } from "@raceiq/backend-core/db/dashboard-recap-queries";

import { dashboardRoutes } from "../../../../src/routes/dashboard-routes";
import { createSessionRoutes } from "@raceiq/sessions-page/server";
import { isSessionIdentityInCatalog } from "../../../../src/games/session-identity";
import { attributeSessionToSelf } from "@raceiq/backend-core/test-support/self-attribution";
const sessionRoutes = createSessionRoutes(isSessionIdentityInCatalog);
const ids: number[] = [];
const gameId = "fm-2023" as GameId;
afterEach(async () => {
  for (const id of ids.splice(0)) await deleteSession(id);
});

async function addSession(ownership: "mine" | "others", carId: string | null = "7", trackId: string | null = "8", selectedGameId: GameId = gameId): Promise<number> {
  const row = await db.insert(sessions).values({
    gameId: selectedGameId, ownership, carId: carId ?? "", trackId: trackId ?? "", createdAt: "2026-06-01T12:00:00.000Z",
  }).returning({ id: sessions.id }).get();
  ids.push(row.id);
  return row.id;
}

async function addLap(sessionId: number, lapNumber: number, lapTime: number, sectorTimes: number[] | null = null): Promise<void> {
  await db.insert(laps).values({ sessionId, lapNumber, lapTime, isValid: true, sectorTimes, createdAt: "2026-06-01T12:00:00.000Z" }).run();
  await attributeSessionToSelf(sessionId);
}
async function publishSectors(sessionId: number, layoutKey: string, trackLengthMeters: number | null = null): Promise<void> {
  const candidate = await prepareDashboardPublicationCandidate(sessionId);
  if (!candidate) throw new Error("Missing dashboard publication candidate");
  const starts = [0, 1 / 3, 2 / 3];
  const published = await publishDashboardSession(candidate, {
    sourceRevision: candidate.sourceRevision,
    captureRevision: `test-${sessionId}`,
    duration: { status: "unavailable", elapsedSeconds: null },
    sectorLayout: { status: "available", key: layoutKey, sectorCount: 3, starts },
    weather: { status: "unavailable", revision: null, conditions: null },
    trackLengthMeters,
    sourceSectorStarts: starts,
  });
  if (!published) throw new Error("Dashboard recap fixture publication failed");
}


test("dashboard recap compares against mine sessions only and excludes current session", async () => {
  const priorMine = await addSession("mine");
  const fasterOthers = await addSession("others");
  const current = await addSession("mine");
  await db.update(sessions).set({ carId: "7", trackId: "8" }).where(eq(sessions.id, priorMine)).run();
  await addLap(priorMine, 1, 90, [30, 30, 30]);
  await addLap(fasterOthers, 1, 50, [10, 20, 20]);
  await addLap(current, 1, 80, [25, 30, 25]);
  const conflictingNativeId = await addSession("mine");
  await db.update(sessions).set({ carId: "9", trackId: "8" }).where(eq(sessions.id, conflictingNativeId)).run();
  await addLap(conflictingNativeId, 1, 40, [5, 15, 20]);
  await publishSectors(conflictingNativeId, "test-layout");
  await db.update(laps).set({ lapTime: 39 }).where(eq(laps.sessionId, conflictingNativeId)).run();
  const incompatibleLayout = await addSession("mine");
  await addLap(incompatibleLayout, 1, 100, [12, 25, 23]);
  await publishSectors(incompatibleLayout, "different-layout-same-count");
  await publishSectors(priorMine, "test-layout");
  await publishSectors(current, "test-layout");

  const recap = await getDashboardSessionRecap(current, gameId);
  expect(recap?.personalBest).toEqual({ isNew: true, previousBestSec: 90 });
  expect(recap?.sectors?.map((sector) => sector.allTimeBestSec)).toEqual([30, 30, 30]);
  await db.update(laps).set({ isValid: false }).where(eq(laps.sessionId, priorMine));
  const afterWinnerInvalidation = await getDashboardSessionRecap(current, gameId);
  expect(afterWinnerInvalidation?.personalBest).toEqual({ isNew: true, previousBestSec: 100 });
  expect(afterWinnerInvalidation?.sectors?.map((sector) => sector.allTimeBestSec)).toEqual([null, null, null]);
});

test("dashboard recap returns null for others, unknown ownership, and deleted sessions", async () => {
  const others = await addSession("others");
  const unknown = await addSession("mine");
  await db.update(sessions).set({ ownership: sql`'unrecognized'` }).where(eq(sessions.id, unknown)).run();
  const missing = await addSession("mine");
  await addLap(others, 1, 70);
  await addLap(unknown, 1, 60);
  await addLap(missing, 1, 80);
  await deleteSession(missing);
  ids.splice(ids.indexOf(missing), 1);
  for (const sessionId of [others, unknown, missing]) {
    expect((await dashboardRoutes.request(`/api/dashboard/sessions/${sessionId}/recap`, { headers: { "X-Game-Id": gameId } })).status).toBe(404);
  }
  expect(await getDashboardSessionRecap(others, gameId)).toBeNull();
  expect(await getDashboardSessionRecap(unknown, gameId)).toBeNull();
  expect(await getDashboardSessionRecap(missing, gameId)).toBeNull();
});

test("dashboard recap HTTP enforces mine and game scope while generic recap remains available", async () => {
  const mine = await addSession("mine");
  const others = await addSession("others");
  await addLap(mine, 1, 80);
  await addLap(others, 1, 70);
  const mineResponse = await dashboardRoutes.request(`/api/dashboard/sessions/${mine}/recap`, { headers: { "X-Game-Id": gameId } });
  expect(mineResponse.status).toBe(200);
  const payload = await mineResponse.json() as Record<string, unknown>;
  expect(JSON.stringify(payload)).not.toMatch(/rawFile|capturePath|provenance/i);
  expect((await dashboardRoutes.request(`/api/dashboard/sessions/${mine}/recap`, { headers: { "X-Game-Id": "acc" } })).status).toBe(404);
  expect((await dashboardRoutes.request(`/api/dashboard/sessions/${others}/recap`, { headers: { "X-Game-Id": gameId } })).status).toBe(404);
  expect((await sessionRoutes.request(`/api/sessions/${others}/recap?gameId=${gameId}`)).status).toBe(200);
});

test("dashboard recap excludes invalid native IDs from comparisons", async () => {
  const current = await addSession("mine");
  const invalid = await addSession("mine", "-1", "-1");
  await addLap(current, 1, 80);
  await addLap(invalid, 1, 20);
  const recap = await getDashboardSessionRecap(current, gameId);
  expect(recap?.personalBest).toEqual({ isNew: true, previousBestSec: null });
});

test("dashboard recap preserves zero lap times in sparkline without treating them as valid", async () => {
  const current = await addSession("mine");
  await addLap(current, 1, 0);
  const recap = await getDashboardSessionRecap(current, gameId);
  expect(recap?.lapsTotal).toBe(1);
  expect(recap?.lapsValid).toBe(0);
  expect(recap?.bestLapSec).toBeNull();
});

test("session recap reads stored weather and asks for capture parsing only while it is missing", async () => {
  const f1 = "f1-2025" as GameId;
  const packets = [[0, 0], [3, 12], [3, 12]].map(([weather, RainPercent]) => ({ gameId: f1, f1: { weather }, RainPercent }) as unknown as TelemetryPacket);
  const row = await db.insert(sessions).values({ gameId: f1, carId: "1", trackId: "1", ownership: "mine", createdAt: "2026-06-01T12:00:00.000Z" }).returning({ id: sessions.id }).get();
  ids.push(row.id);
  await addLap(row.id, 1, 90);
  const readRecap = async () => (await sessionRoutes.request(`/api/sessions/${row.id}/recap?gameId=${f1}`)).json();

  expect(await readRecap()).toMatchObject({ weather: null, evidencePending: true });

  const candidate = await prepareDashboardPublicationCandidate(row.id);
  expect(await publishDashboardSession(candidate!, {
    sourceRevision: candidate!.sourceRevision, captureRevision: "weather",
    duration: { status: "unavailable", elapsedSeconds: null }, sectorLayout: null,
    weather: { status: "available", revision: "weather", conditions: telemetryToTrackConditions(packets) },
    trackLengthMeters: null, sourceSectorStarts: null,
  })).toBe(true);
  expect(await readRecap()).toMatchObject({ weather: { kind: 3, rainPercent: 8 }, evidencePending: false });

  await db.run(sql`UPDATE dashboard_session_summaries SET weather_conditions_json=json_remove(weather_conditions_json,'$.weatherKind') WHERE session_id=${row.id}`);
  expect(await readRecap()).toMatchObject({ weather: null, evidencePending: true });
});

test("track conditions leave rain and sky category unset when the source reports neither", () => {
  const packet = { gameId: "lmu", lmu: {}, AirTemp: 20, WeatherType: NaN, RainPercent: NaN } as unknown as TelemetryPacket;
  expect(telemetryToTrackConditions(packet)).toMatchObject({ weatherKind: null, rainPercent: null, rainIntensity: 0 });
});

test("RaceRoom recap uses published native length and compares sectors only within the matching layout", async () => {
  const rr = "raceroom" as GameId;
  const sameLayout = await addSession("mine", "12829", "2520", rr);
  const otherLayout = await addSession("mine", "12829", "2520", rr);
  const current = await addSession("mine", "12829", "2520", rr);
  await addLap(sameLayout, 1, 90, [30, 30, 30]);
  await addLap(otherLayout, 1, 60, [10, 20, 30]);
  await addLap(current, 1, 80, [25, 30, 25]);
  await publishSectors(sameLayout, "raceroom:2520:0,0.33,0.66", 3000);
  await publishSectors(otherLayout, "raceroom:2520:different-boundaries", 3000);
  await publishSectors(current, "raceroom:2520:0,0.33,0.66", 3000);
  const recap = await getSessionRecapData(current, rr);
  expect(recap?.trackLengthM).toBe(3000);
  expect(recap?.allTimeBestSectors).toEqual([30, 30, 30]);
});

test("RaceRoom first-session sectors remain legitimate records", async () => {
  const rr = "raceroom" as GameId;
  const current = await addSession("mine", "12829", "2520", rr);
  await addLap(current, 1, 80, [25, 30, 25]);
  await publishSectors(current, "raceroom:2520:0,0.33,0.66", 3000);
  const recap = await getSessionRecapData(current, rr);
  expect(recap?.allTimeBestSectors).toEqual([null, null, null]);
  const dashboard = await getDashboardSessionRecap(current, rr);
  expect(dashboard?.sectors?.map((sector) => sector.status)).toEqual(["record", "record", "record"]);
});
