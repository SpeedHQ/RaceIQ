import { describe, expect, test } from "bun:test";
import { cleanLapTrend, sectorGaps, sessionCleanDrivingScore } from "../../src/components/home/dashboard-insights";
import { dashboardPeriodStart } from "@raceiq/client-platform/hooks/dashboard";

test("dashboard periods use UTC boundaries independent of DST dates", () => {
  const now = new Date("2026-11-01T07:30:00.000Z");
  expect(dashboardPeriodStart(now, "today").toISOString()).toBe("2026-11-01T00:00:00.000Z");
  expect(dashboardPeriodStart(now, "week").toISOString()).toBe("2026-10-25T07:30:00.000Z");
  expect(dashboardPeriodStart(now, "month").toISOString()).toBe("2026-10-02T07:30:00.000Z");
  expect(dashboardPeriodStart(now, "year").toISOString()).toBe("2025-11-01T07:30:00.000Z");
});

describe("session clean driving score", () => {
  test("scores valid timed laps and excludes untimed rows", () => {
    expect(sessionCleanDrivingScore([
      { lapTimeSec: 90, isValid: true },
      { lapTimeSec: 91, isValid: true },
      { lapTimeSec: 95, isValid: false },
      { lapTimeSec: 0, isValid: false },
      { lapTimeSec: -1, isValid: true },
      { lapTimeSec: Number.NaN, isValid: false },
    ])).toEqual({ clean: 2, completed: 3, score: 67 });
  });

  test("distinguishes no timed laps from a fully invalid session", () => {
    expect(sessionCleanDrivingScore([])).toEqual({ clean: 0, completed: 0, score: null });
    expect(sessionCleanDrivingScore([{ lapTimeSec: 0, isValid: true }])).toEqual({ clean: 0, completed: 0, score: null });
    expect(sessionCleanDrivingScore([{ lapTimeSec: 90, isValid: false }])).toEqual({ clean: 0, completed: 1, score: 0 });
    expect(sessionCleanDrivingScore([{ lapTimeSec: 90, isValid: true }])).toEqual({ clean: 1, completed: 1, score: 100 });
  });
});

describe("clean lap trend", () => {
  const day = (validLaps: number, positiveLaps: number) => ({
    day: "2026-10-01", from: "2026-10-01T00:00:00.000Z", to: "2026-10-02T00:00:00.000Z",
    validLaps, positiveLaps, cleanRate: positiveLaps ? validLaps / positiveLaps : null, drivenSeconds: 0, podiums: 0,
  });

  test("gives one rate per driven day and skips days without laps", () => {
    expect(cleanLapTrend([day(1, 2), day(0, 0), day(3, 3), day(0, 4)])).toEqual([0.5, 1, 0]);
    expect(cleanLapTrend([day(0, 0)])).toEqual([]);
  });

  test("pools neighbouring days by laps when a long period has too many", () => {
    const trend = cleanLapTrend([day(9, 9), day(0, 1), ...Array.from({ length: 23 }, () => day(1, 1))]);
    expect(trend).toHaveLength(9);
    expect(trend[0]).toBeCloseTo(10 / 11);
  });
});

describe("sector gaps", () => {
  const sector = (index: number, bestLapSec: number, sessionBestSec: number, allTimeBestSec: number | null) =>
    ({ index, bestLapSec, sessionBestSec, allTimeBestSec, status: "lost" as const });
  const recap = (sectors: ReturnType<typeof sector>[], deltaToBestSec: number, lapsValid = 2) =>
    ({ sectors, lapsValid, theoretical: { bestSectorTimes: [], sumSec: 0, deltaToBestSec } });

  test("measures each sector against the faster of this session and earlier ones", () => {
    const gaps = sectorGaps(recap([sector(1, 32, 31.5, 31.75), sector(2, 30, 30, 29.75), sector(3, 28, 28, null)], 0.5));
    expect(gaps?.sectors.map(({ gapSec }) => gapSec)).toEqual([0.5, 0.25, 0]);
    expect(gaps?.totalSec).toBe(0.75);
    expect(gaps?.bestSectorsSec).toBe(89.25);
  });

  test("is unavailable without sectors or anything to compare", () => {
    expect(sectorGaps({ sectors: null, theoretical: null, lapsValid: 4 })).toBeNull();
    expect(sectorGaps(recap([sector(1, 32, 32, null), sector(2, 30, 30, null)], 0, 1))).toBeNull();
    expect(sectorGaps(recap([sector(1, 32, 32, 31), sector(2, 30, 30, 30)], 0, 1))?.totalSec).toBe(1);
  });

  test("is unavailable when session bests stand in for the best lap's sectors", () => {
    expect(sectorGaps(recap([sector(1, 32, 32, 31), sector(2, 30, 30, 29)], 0.4))).toBeNull();
    expect(sectorGaps(recap([sector(1, 32, 32, 31), sector(2, 30, 30, 29)], 0.002))?.totalSec).toBe(2);
  });
});
