import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { deleteSession, getSessions } from "@raceiq/backend-core/db/session-queries";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { db } from "@raceiq/db";
import { laps } from "@raceiq/db/schema";
import { inArray } from "drizzle-orm";
import { initServerGameAdapters } from "../../../src/games/init";
import { importRoutes } from "../../../src/routes/dev/import-routes";

const RECORDING = resolve(import.meta.dir, "../../../../../packages/test-fixtures/artifacts/sessions/fm-2023-2026-04-09T21-55-03-186Z.bin.gz");
const sessionIds = new Set<number>();

initServerGameAdapters();
registerDriverProfileLapNotifier(() => {});

afterAll(async () => {
  for (const id of sessionIds) await deleteSession(id);
  stopMaintenanceTasks();
});

/** Frames 7,900 to 11,200: the end of lap 0 and all of lap 1. */
function oneLapDump(): Buffer {
  const source = gunzipSync(readFileSync(RECORDING));
  let offset = 0;
  let start = 0;
  for (let frame = 0; frame < 11_200; frame++) {
    if (frame === 7_900) start = offset;
    offset += 4 + source.readUInt32LE(offset);
  }
  return source.subarray(start, offset);
}

function importDump(name: string, bytes: Uint8Array, ownership = "mine") {
  const form = new FormData();
  form.append("file", new File([new Uint8Array(bytes)], name));
  form.append("ownership", ownership);
  return importRoutes.request("/api/dev/import-dump", { method: "POST", body: form });
}

test("a dump saves its laps through the live pipeline", async () => {
  const response = await importDump("fm-2023-one-lap.bin", oneLapDump());
  expect(response.status).toBe(200);
  const result = await response.json() as { ok: boolean; gameId: string; routePrefix: string; packetCount: number; laps: { lapId: number; sessionId: number; lapTime: number }[] };
  for (const { sessionId } of result.laps) sessionIds.add(sessionId);
  expect(result).toMatchObject({ ok: true, gameId: "fm-2023", routePrefix: "fm23" });
  expect(result.packetCount).toBeGreaterThan(100);
  expect(result.laps.length).toBeGreaterThan(0);
  const saved = await db.select().from(laps).where(inArray(laps.id, result.laps.map(({ lapId }) => lapId))).all();
  expect(saved.map(({ id, sessionId, lapTime }) => ({ lapId: id, sessionId, lapTime })).toSorted((a, b) => a.lapId - b.lapId))
    .toEqual(result.laps.map(({ lapId, sessionId, lapTime }) => ({ lapId, sessionId, lapTime })).toSorted((a, b) => a.lapId - b.lapId));
  expect((await getSessions("fm-2023")).some(({ id }) => sessionIds.has(id))).toBe(true);
}, 60_000);

test.each([
  ["unknown game", "race.bin", "mine", "Could not detect gameId"],
  ["not a dump", "fm-2023.txt", "mine", "dump file"],
  ["no ownership", "fm-2023-empty.bin", "", "ownership must be"],
  ["no packets", "fm-2023-empty.bin", "mine", "No packets found"],
])("refuses a file with %s", async (_problem, name, ownership, reason) => {
  const response = await importDump(name, new Uint8Array(), ownership);
  expect(response.status).toBe(400);
  expect((await response.json() as { error: string }).error).toContain(reason);
});
