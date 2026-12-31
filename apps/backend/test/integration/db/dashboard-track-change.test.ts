import { afterEach, expect, test } from "bun:test";
import { attributeSessionToSelf } from "@raceiq/backend-core/test-support/self-attribution";
import { prepareDashboardPublicationCandidate, publishDashboardSession } from "@raceiq/backend-core/db/dashboard-summary-queries";
import { deleteSession, updateSessionCarTrack } from "@raceiq/backend-core/db/session-queries";
import { getTrackLengthMeters } from "@raceiq/backend-core/tracks/info";
import { client, db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { initServerGameAdapters } from "../../../src/games/init";

initServerGameAdapters();
const ids: number[] = [];

afterEach(async () => {
  for (const id of ids.splice(0)) {
    await deleteSession(id);
    const tombstone = await prepareDashboardPublicationCandidate(id);
    if (tombstone) await publishDashboardSession(tombstone);
  }
});

test("correcting a session's track replaces the old track's length and keeps its duration", async () => {
  const correctedLength = getTrackLengthMeters("fm-2023", "110");
  expect(correctedLength).toBeGreaterThan(1000);
  const { id } = await db.insert(sessions).values({
    gameId: "fm-2023", carId: "2860", trackId: "530", ownership: "mine", createdAt: "2026-06-01T12:00:00.000Z", sessionType: "race",
  }).returning({ id: sessions.id }).get();
  ids.push(id);
  await db.insert(laps).values({ sessionId: id, lapNumber: 1, lapTime: 91, isValid: true, createdAt: "2026-06-01T12:00:00.000Z" }).run();
  await attributeSessionToSelf(id);
  const candidate = (await prepareDashboardPublicationCandidate(id))!;
  await publishDashboardSession(candidate, {
    sourceRevision: candidate.sourceRevision, captureRevision: "capture-v1",
    duration: { status: "available", elapsedSeconds: 3600 },
    sectorLayout: { status: "available", key: "old-track", sectorCount: 2, starts: [0, 0.5] },
    weather: { status: "unavailable", revision: null, conditions: null },
    trackLengthMeters: 7000, sourceSectorStarts: [0, 0.5],
  });

  await updateSessionCarTrack(id, "2860", "110");
  expect(await publishDashboardSession((await prepareDashboardPublicationCandidate(id))!)).toBe(true);

  const { rows } = await client.execute({
    sql: `SELECT s.track_length_meters, s.sector_layout_key, s.elapsed_seconds, d.distance_meters
      FROM dashboard_session_summaries s JOIN dashboard_session_days d USING(session_id) WHERE session_id=?`, args: [id],
  });
  expect(rows[0]).toMatchObject({
    track_length_meters: correctedLength, distance_meters: correctedLength,
    sector_layout_key: null, elapsed_seconds: 3600,
  });
});
