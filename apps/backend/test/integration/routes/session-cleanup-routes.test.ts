import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq, inArray } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { resolveRecordingDirectory } from "@raceiq/runtime-config/recording-directory";
import { createSessionRoutes } from "@raceiq/sessions-page/server";
import { isSessionIdentityInCatalog } from "../../../src/games/session-identity";
import { storageRoutes } from "../../../src/routes/system/storage-routes";

const sessionRoutes = createSessionRoutes(isSessionIdentityInCatalog);
const recorded: number[] = [];
const directories: string[] = [];

afterEach(async () => {
  if (recorded.length) {
    await db.delete(laps).where(inArray(laps.sessionId, recorded)).run();
    await db.delete(sessions).where(inArray(sessions.id, recorded.splice(0))).run();
  }
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

async function recordSession(content: string) {
  const directory = join(resolveRecordingDirectory(), `cleanup-route-${crypto.randomUUID()}`);
  mkdirSync(directory, { recursive: true });
  directories.push(directory);
  const path = join(directory, "drive.bin");
  writeFileSync(path, content);
  const { id } = await db.insert(sessions).values({ gameId: "fm-2023", carId: "1", trackId: "1", rawFile: path, lapDetectorVersion: "lapdetector_v1" }).returning({ id: sessions.id }).get();
  recorded.push(id);
  await db.insert(laps).values({ sessionId: id, lapNumber: 1, lapTime: 90, isValid: true }).run();
  return { id, path };
}

const send = (path: string, body: object) => storageRoutes.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("cleanup previews without deleting, then removes only the recording of a session that is not a favourite", async () => {
  const cleaned = await recordSession("old drive");
  const favourite = await recordSession("best drive");
  const marked = await sessionRoutes.request(`/api/sessions/${favourite.id}/favorite`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ favorite: true }) });
  expect(marked.status).toBe(200);
  const request = { mode: "selected", sessionIds: [cleaned.id, favourite.id] };
  const plan = { candidateSessionIds: [cleaned.id], protectedSessionIds: [favourite.id], fileCount: 1, reclaimableBytes: 9 };

  const preview = await send("/api/storage/session-cleanup/preview", request);
  expect(preview.status).toBe(200);
  expect(await preview.json()).toMatchObject(plan);
  expect([existsSync(cleaned.path), existsSync(favourite.path)]).toEqual([true, true]);

  const cleanup = await send("/api/storage/session-cleanup", request);
  expect(cleanup.status).toBe(200);
  expect(await cleanup.json()).toMatchObject({ cleanedSessionIds: [cleaned.id], protectedSessionIds: [favourite.id], deletedFiles: 1, freedBytes: 9, failed: [] });
  expect([existsSync(cleaned.path), existsSync(favourite.path)]).toEqual([false, true]);
  const kept = await db.select({ id: sessions.id, rawFile: sessions.rawFile, lapTime: laps.lapTime }).from(sessions).innerJoin(laps, eq(laps.sessionId, sessions.id)).where(inArray(sessions.id, recorded)).orderBy(sessions.id).all();
  expect(kept).toEqual([{ id: cleaned.id, rawFile: null, lapTime: 90 }, { id: favourite.id, rawFile: favourite.path, lapTime: 90 }]);
});

test("cleanup refuses a request without a known mode", async () => {
  for (const path of ["/api/storage/session-cleanup/preview", "/api/storage/session-cleanup"]) expect((await send(path, { mode: "everything" })).status).toBe(400);
});
