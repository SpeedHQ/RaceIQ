import { afterAll, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
const ACC_RECORDING = resolve(import.meta.dir, "../../../../../packages/test-fixtures/artifacts/sessions/acc-2026-04-10T02-55-22-777Z.bin.gz");
const AC_EVO_RECORDING = resolve(import.meta.dir, "../../../../../packages/test-fixtures/artifacts/sessions/ac-evo-2026-04-15T17-12-25-825Z.bin.gz");
const LMU_RECORDING = resolve(import.meta.dir, "../../../../../packages/test-fixtures/artifacts/sessions/lmu-spa-iron-lynx-gte.bin.gz");
const AMS2_RECORDING = resolve(import.meta.dir, "../../../../../packages/test-fixtures/artifacts/sessions/ams2-qualifying.bin.gz");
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

const dumpStart = (recording: string, bytes: number) => gunzipSync(readFileSync(recording)).subarray(0, bytes);

/** An AMS2 dump must end on a whole frame, and a frame count of zero means "until the end". */
function shortAms2Dump(): Buffer {
  const source = gunzipSync(readFileSync(AMS2_RECORDING));
  let offset = 16;
  for (let frame = 0; frame < 200; frame++) offset += 4 + source.readUInt32LE(offset);
  const dump = Buffer.from(source.subarray(0, offset));
  dump.writeUInt32LE(0, 12);
  return dump;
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
  ["acc", () => dumpStart(ACC_RECORDING, 2_000_000), "mclaren_720s_gt3_evo", "brands_hatch"],
  ["ac-evo", () => dumpStart(AC_EVO_RECORDING, 2_000_000), "Porsche 992 GT3 R Rennsport", null],
  ["lmu", () => dumpStart(LMU_RECORDING, 1_000_000), "Iron Lynx #60:LM", "Circuit de Spa-Francorchamps"],
  ["ams2", shortAms2Dump, "Volkswagen Polo", "BrandsHatch - BrandsHatch_Indy"],
] as const)("a %s dump reports the car and track it was driven with", async (gameId, dump, carModel, trackName) => {
  const response = await importDump(`${gameId}-short.bin`, dump());
  const result = await response.json() as { packetCount: number; laps: { sessionId: number }[] };
  for (const { sessionId } of result.laps ?? []) sessionIds.add(sessionId);
  expect(result).toMatchObject({ ok: true, gameId, carModel, trackName });
  expect(result.packetCount).toBeGreaterThan(100);
}, 60_000);

test("a dump with AC Evo's own header imports as AC Evo and is refused as ACC", async () => {
  const dump = dumpStart(AC_EVO_RECORDING, 2_000_000);
  dump.write("ACEVTST\0", 0, "latin1");
  dump.writeUInt32LE(1, 8);

  const imported = await importDump("ac-evo-own-header.bin", dump);
  const result = await imported.json() as { packetCount: number; laps: { sessionId: number }[] };
  for (const { sessionId } of result.laps ?? []) sessionIds.add(sessionId);
  expect(imported.status).toBe(200);
  expect(result).toMatchObject({ ok: true, gameId: "ac-evo", carModel: "Porsche 992 GT3 R Rennsport" });
  expect(result.packetCount).toBeGreaterThan(100);

  const mislabelled = await importDump("acc-own-header.bin", dump);
  expect(mislabelled.status).toBe(400);
  expect((await mislabelled.json() as { error: string }).error).toContain("No packets found");
}, 60_000);

test("a damaged AMS2 dump fails with the reader's reason", async () => {
  const response = await importDump("ams2-damaged.bin", new Uint8Array(4));
  expect(response.status).toBe(500);
  const result = await response.json() as { error: string; details: string };
  expect(result.error).toBe("Import failed");
  expect(result.details).toContain("AMS2 dump");
});

test("a refused dump leaves no temp file behind", async () => {
  const dumps = () => readdirSync(tmpdir()).filter((name) => name.startsWith("raceiq-dump-"));
  const before = new Set(dumps());
  expect((await importDump("fm-2023-empty.bin", new Uint8Array())).status).toBe(400);
  expect(dumps().filter((name) => !before.has(name))).toEqual([]);
});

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
