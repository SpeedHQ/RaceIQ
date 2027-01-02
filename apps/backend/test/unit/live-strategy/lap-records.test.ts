import { expect, test } from "bun:test";
import { lapRecords } from "@raceiq/backend-core/live-strategy/lap-records";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";

const lap = (id: number, sessionId: number, lapTime: number, over: Partial<LapMeta> = {}): LapMeta =>
  ({ id, sessionId, lapTime, lapNumber: id, isValid: true, classification: "pace", createdAt: `2027-01-0${sessionId}`, ...over }) as LapMeta;

test("the all-time best is a valid pace lap of any session, and a faster invalid lap is told apart", () => {
  const records = lapRecords([
    lap(1, 1, 90), lap(2, 1, 88), lap(3, 2, 89),
    lap(4, 2, 87, { isValid: false, invalidReason: "track limits" }),
    lap(5, 2, 40, { isValid: false, invalidReason: "telemetry distance too short" }),
  ], 2);
  expect(records.bestValid).toMatchObject({ lapId: 2, timeS: 88, thisSession: false });
  expect(records.fastest).toMatchObject({ lapId: 4, timeS: 87, valid: false, thisSession: true });
  expect(records.sessions.map(({ bestValidS, laps }) => ({ bestValidS, laps: laps.map(({ timeS }) => timeS) }))).toEqual([
    { bestValidS: 89, laps: [89, 87] }, { bestValidS: 88, laps: [90, 88] },
  ]);
});

test("without a valid lap there is no all-time best, only the fastest full lap", () => {
  const records = lapRecords([lap(1, 1, 127.3, { isValid: false, invalidReason: "track limits", classification: "grid_start" })], 2);
  expect(records.bestValid).toBeNull();
  expect(records.fastest).toMatchObject({ timeS: 127.3, valid: false, classification: "grid_start" });
});
