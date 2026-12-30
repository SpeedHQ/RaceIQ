import { expect, test } from "bun:test";
import type { DriverSpread } from "@raceiq/shared/racing/driver-profile/corners";
import { buildCornerAnalysis } from "../../../src/driver-profile/corners/analysis";
import type { CornerTurnRow } from "../../../src/driver-profile/corners/query-sql";

const NONE: DriverSpread = { current: null, previous: null };
const turn = (cornerIndex: number, current: number, previous: number | null): CornerTurnRow => ({
  carId: "car-a", trackId: "track-a", cornerIndex, cornerLabel: `T${cornerIndex}`, passes: 5, sessions: 2, timeSpreadS: { current, previous },
  minSpeedMps: NONE, minSpeedSpreadMps: NONE, brakeReleaseSpreadM: NONE, throttlePickupSpreadM: NONE, minSpeedTrendMpsPer30d: null,
});
const analyse = (turns: CornerTurnRow[], steering: DriverSpread[] = []) => buildCornerAnalysis({
  gameId: "fm-2023", now: new Date("2026-06-01T00:00:00.000Z"), eligibleLaps: 50, result: { measuredLaps: 45, turns, throttleRampS: NONE, steering },
});

test("the summary compares only turns and cars measured in both windows", () => {
  const { summary } = analyse([turn(1, 0.9, null), turn(2, 0.4, 0.5), turn(3, 0.2, 0.1)], [{ current: 0.6, previous: null }, { current: 0.3, previous: 0.2 }]);
  expect(summary.timeSpreadS).toEqual({ current: 0.3, previous: 0.3 });
  expect(summary.steeringSpreadPerS).toEqual({ current: 0.3, previous: 0.2 });
});

test("without a shared turn the summary shows the current window alone", () => {
  expect(analyse([turn(1, 0.9, null), turn(2, 0.5, null)]).summary.timeSpreadS).toEqual({ current: 0.7, previous: null });
  expect(analyse([]).summary.timeSpreadS).toEqual(NONE);
});

test("ten turns are listed in the given order while all are counted", () => {
  const analysis = analyse(Array.from({ length: 12 }, (_, index) => turn(index, 2 - index / 10, null)));
  expect(analysis.turns.map(({ cornerIndex }) => cornerIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  expect(analysis.summary.turnsMeasured).toBe(12);
  expect(analysis.coverage).toEqual({ eligibleLaps: 50, measuredLaps: 45 });
});
