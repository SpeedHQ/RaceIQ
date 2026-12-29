import { afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { encodeFrameLength, encodeMetaFrame, encodeSegmentBoundaryFrame, iterateSessionCaptureRecords, iterateSessionFrames } from "@raceiq/capture-formats/session/framing";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { convertSeedFramesToSparse } from "@raceiq/tooling-data/data/seed-capture-conversion";
import { initServerGameAdapters } from "../../../src/games/init";
import { client, db } from "@raceiq/db";
import { sessions } from "@raceiq/db/schema";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import {
  markDashboardCaptureCheckpoint,
  processDashboardSession,
} from "@raceiq/backend-core/session-capture/dashboard-processor";
import {
  prepareDashboardPublicationCandidate,
  publishDashboardSession,
} from "@raceiq/backend-core/db/dashboard-summary-queries";

import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { createRecording, drivenRows } from "@raceiq/game-iracing/test-support/games/iracing-ibt";
const fixture = resolve(import.meta.dir, "../../../../../packages/test-fixtures/artifacts/sessions/acc-2026-04-23T16-42-16-158Z.bin.gz");
const sessionIds: number[] = [];
const tempDirs: string[] = [];

beforeAll(() => initServerGameAdapters());

afterEach(async () => {
  for (const sessionId of sessionIds.splice(0)) await deleteSession(sessionId);
  for (const path of tempDirs.splice(0)) await rm(path, { recursive: true, force: true });
});

async function sparseFixturePath(): Promise<string> {
  const converted = await convertSeedFramesToSparse(
    "acc",
    iterateSessionFrames(gunzipSync(await readFile(fixture))),
  );
  tempDirs.push(dirname(converted.path));
  return converted.path;
}

async function seedSession(rawFile?: string): Promise<number> {
  const capturePath = rawFile ?? await sparseFixturePath();
  const row = await db.insert(sessions).values({
    gameId: "acc", carId: "7", trackId: "8",
    ownership: "mine", createdAt: "2026-04-23T16:42:16.158Z", sessionType: "practice", rawFile: capturePath,
  }).returning({ id: sessions.id }).get();
  sessionIds.push(row.id);
  return row.id;
}


async function readSession(sessionId: number) {
  const result = await client.execute({
    sql: `SELECT st.source_revision, st.published_revision, st.capture_dirty, st.capture_ready, st.metadata_dirty,
      p.capture_revision, p.duration_status, p.elapsed_seconds, p.sector_layout_key, p.sector_count, p.sector_status,
      p.source_sector_starts_json, p.weather_status, p.weather_conditions_json
      FROM dashboard_summary_state st LEFT JOIN dashboard_session_summaries p ON p.session_id=st.session_id
      WHERE st.session_id=?`,
    args: [sessionId],
  });
  return result.rows[0] as Record<string, unknown>;
}

test("active checkpoint publishes metadata first; finalized capture facts publish once", async () => {
  const sessionId = await seedSession();
  await markDashboardCaptureCheckpoint(sessionId, false);
  const staleCandidate = await prepareDashboardPublicationCandidate(sessionId);
  expect(staleCandidate).not.toBeNull();
  expect(await processDashboardSession(sessionId)).toBe(true);
  let row = await readSession(sessionId);
  expect(row).toMatchObject({ capture_dirty: 1, capture_ready: 0, metadata_dirty: 0 });
  expect(row.capture_revision).toBeNull();

  const activeRevision = Number(row.source_revision);
  await markDashboardCaptureCheckpoint(sessionId, true);
  row = await readSession(sessionId);
  expect(Number(row.source_revision)).toBeGreaterThan(activeRevision);
  expect(row.capture_ready).toBe(1);
  expect(await processDashboardSession(sessionId)).toBe(true);

  row = await readSession(sessionId);
  expect(row).toMatchObject({ capture_dirty: 0, capture_ready: 1, metadata_dirty: 0 });
  expect(Number(row.published_revision)).toBe(Number(row.source_revision));
  expect(row).toMatchObject({ duration_status: "unavailable", elapsed_seconds: null, sector_status: "unavailable", weather_status: "available" });
  const conditionsJson = row.weather_conditions_json;
  if (typeof conditionsJson !== "string") throw new Error("Expected weather_conditions_json when weather is available");
  expect(JSON.parse(conditionsJson)).toHaveProperty("frames");
  const captureRevision = row.capture_revision;
  expect(await publishDashboardSession(staleCandidate!, {
    sourceRevision: staleCandidate!.sourceRevision,
    captureRevision: "stale-candidate",
    duration: { status: "unavailable", elapsedSeconds: null },
    sectorLayout: null,
    weather: { status: "unavailable", revision: null, conditions: null },
    trackLengthMeters: null,
    sourceSectorStarts: null,
  })).toBe(false);
  expect((await readSession(sessionId)).capture_revision).toBe(captureRevision);
  expect(row.sector_layout_key).toBeNull();
});
test("capture identity depends on source content, not lossless gzip representation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-dashboard-capture-"));
  tempDirs.push(directory);
  const sparsePath = await sparseFixturePath();
  const sparseBytes = await readFile(sparsePath);
  const compressedPath = join(directory, "capture.bin.gz");
  const rawPath = join(directory, "capture.bin");
  await writeFile(compressedPath, gzipSync(sparseBytes));
  await writeFile(rawPath, sparseBytes);

  const compressedSessionId = await seedSession(compressedPath);
  const rawSessionId = await seedSession(rawPath);
  for (const sessionId of [compressedSessionId, rawSessionId]) {
    await markDashboardCaptureCheckpoint(sessionId, true);
    expect(await processDashboardSession(sessionId)).toBe(true);
  }
  expect((await readSession(compressedSessionId)).capture_revision).toBe(
    (await readSession(rawSessionId)).capture_revision,
  );
});

test("original iRacing IBT recording publishes capture facts without BIN framing", async () => {
  initGameAdapters();
  const recording = createRecording("dashboard-driven.ibt", drivenRows());
  tempDirs.push(dirname(recording.path));
  const row = await db.insert(sessions).values({
    gameId: "iracing", carId: "1", trackId: "1", source: "ibt",
    ownership: "mine", createdAt: "2026-04-23T16:42:16.158Z", sessionType: "practice", rawFile: recording.path,
  }).returning({ id: sessions.id }).get();
  sessionIds.push(row.id);
  await markDashboardCaptureCheckpoint(row.id, true);
  expect(await processDashboardSession(row.id)).toBe(true);
  const published = await readSession(row.id);
  expect(published).toMatchObject({ capture_dirty: 0, capture_ready: 1 });
  expect(published.capture_revision).not.toBeNull();
  expect(Number(published.published_revision)).toBe(Number(published.source_revision));
});

test.each([
  { name: "adds up both segments without the gap between them", times: [1_000, 3_000, 10_000, 10_500], expected: { duration_status: "available", elapsed_seconds: 2.5 } },
  { name: "is unavailable when a segment's clock runs backwards", times: [3_000, 1_000, 10_000, 10_500], expected: { duration_status: "unavailable", elapsed_seconds: null } },
])("session duration $name", async ({ times, expected }) => {
  const game = getServerGame("acc");
  const frames: Buffer[] = [];
  for (const record of iterateSessionCaptureRecords(gunzipSync(await readFile(fixture)))) {
    if (record.kind === "frame" && game.tryParse(record.frame, game.createParserState())) frames.push(record.frame);
    if (frames.length === times.length) break;
  }
  const recorded = frames.map((frame, index) => Buffer.concat([encodeFrameLength(frame.length, times[index]!), frame]));
  const directory = await mkdtemp(join(tmpdir(), "raceiq-dashboard-duration-"));
  tempDirs.push(directory);
  const rawFile = join(directory, "capture.bin");
  await writeFile(rawFile, Buffer.concat([encodeMetaFrame(times.length), ...recorded.slice(0, 2), encodeSegmentBoundaryFrame(), ...recorded.slice(2)]));
  const sessionId = await seedSession(rawFile);
  await markDashboardCaptureCheckpoint(sessionId, true);
  expect(await processDashboardSession(sessionId)).toBe(true);
  expect(await readSession(sessionId)).toMatchObject(expected);
});
