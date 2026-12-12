import { accRecordingSupport } from "@raceiq/game-acc/test-support/recordings";
import { test, expect, afterAll } from "bun:test";
import { parseDump } from "@raceiq/test-support/recordings/parse-dump";
import { stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";

afterAll(() => stopMaintenanceTasks());

initGameAdapters();

test("parseDump runs against the problem recording without throwing", async () => {
  const result = await parseDump(accRecordingSupport, "packages/test-fixtures/artifacts/sessions/acc-2026-04-10T02-59-28-972Z.bin.gz");
  expect(result.laps.length).toBeGreaterThan(0);
}, { timeout: 30000 });

test("V3 recording persists ACC source validity for completed laps", async () => {
  const result = await parseDump(accRecordingSupport, "packages/test-fixtures/artifacts/sessions/acc-2026-04-23T16-42-16-158Z.bin.gz");
  const byLap = new Map(result.laps.map((lap) => [lap.lapNumber, lap]));
  expect(byLap.get(2)).toMatchObject({ isValid: true, invalidReason: null });
  expect(byLap.get(3)).toMatchObject({ isValid: false, invalidReason: "game reported invalid" });
  expect(byLap.get(4)).toMatchObject({ isValid: false, invalidReason: "incomplete" });
  expect(byLap.get(3)?.packets.at(-2)?.acc?.isValidLap).toBe(false);
}, { timeout: 60000 });
