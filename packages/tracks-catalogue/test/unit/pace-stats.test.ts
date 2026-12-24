import { describe, expect, test } from "bun:test";
import type { TrackLap } from "../../contracts/laps";
import { buildPaceStats, paceTrend, PACE_LAP_LIMIT } from "../../ui/track/detail/pace-stats";

function lap(lapId: number, sessionId: number | null, lapTime: number, extra: Partial<TrackLap> = {}): TrackLap {
  return {
    processing: { state: "ready", stage: null, error: null }, lapId, lapNumber: lapId, lapTime, carId: "1", carName: "Car", carClass: "A", pi: 0,
    sessionId, classification: null, ...extra,
  };
}

describe("buildPaceStats", () => {
  test("is null when no lap counts as pace", () => {
    expect(buildPaceStats([lap(1, 1, 90, { isValid: false }), lap(2, 1, 200, { classification: "out" })], 3)).toBeNull();
  });

  test("counts free-roam runs through car resets and circuit categories, never other invalid runs", () => {
    const laps = [
      lap(1, 1, 95, { isValid: false, invalidReason: "car reset", classification: "in_lap" }),
      lap(2, 1, 80, { isValid: false, invalidReason: "track limits" }),
      lap(3, 1, 99, { isValid: true, classification: "out_lap" }),
    ];
    expect(buildPaceStats(laps, 0)).toBeNull();
    expect(buildPaceStats(laps, 0, true)!.laps.map((paceLap) => paceLap.lapId)).toEqual([1, 3]);
  });

  test("keeps only the most recent laps, counted after the caller's filtering", () => {
    const laps = Array.from({ length: PACE_LAP_LIMIT + 5 }, (_, index) => lap(index + 1, 1, index < 5 ? 10 : 90));
    const stats = buildPaceStats(laps, 0)!;
    expect(stats.lapCount).toBe(PACE_LAP_LIMIT);
    expect(stats.best.lapTime).toBe(90);
  });

  test("orders sessions by recording order and groups session-less laps by day", () => {
    const stats = buildPaceStats([
      lap(5, 2, 88),
      lap(1, 1, 90),
      lap(3, null, 91, { createdAt: "2026-01-02 10:00:00" }),
      lap(4, null, 92, { createdAt: "2026-01-02 18:00:00" }),
      lap(2, null, 93, { createdAt: "2026-01-01 10:00:00" }),
    ], 0)!;
    expect(stats.sessions.map((session) => session.laps.map((sessionLap) => sessionLap.lapId))).toEqual([[1], [2], [3, 4], [5]]);
  });

  test("builds the theoretical best from full sector sets only and names the source laps", () => {
    const stats = buildPaceStats([
      lap(1, 1, 90, { sectorTimes: [30, 30, 30] }),
      lap(2, 1, 89, { sectorTimes: [28, 31, 30] }),
      lap(3, 2, 91, { sectorTimes: [1, 0, 1] }),
      lap(4, 2, 92, { sectorTimes: [20, 20] }),
    ], 3)!;
    expect(stats.theoretical!.total).toBe(88);
    expect(stats.theoretical!.gap).toBe(1);
    expect(stats.theoretical!.sectors.map((sector) => sector.lap.lapId)).toEqual([2, 1, 1]);
    expect(stats.sessions[1].theoretical).toBeNull();
    expect(stats.sessions[1].leftOnTable).toBeNull();
  });

  test("measures consistency as the middle-half spread, per session and over all recent laps", () => {
    const stats = buildPaceStats([90, 91, 92, 93, 120].map((time, index) => lap(index + 1, 1, time)), 0)!;
    expect(stats.sessions[0]).toMatchObject({ best: 90, median: 92, p25: 91, p75: 93, spread: 2 });
    expect(stats).toMatchObject({ median: 92, spread: 2 });
  });
});

describe("buildPaceStats over three sessions with an invalid lap and an unsectored lap", () => {
  const sectors = (lapId: number, sessionId: number, lapTime: number, sectorTimes: number[], extra: Partial<TrackLap> = {}) => lap(lapId, sessionId, lapTime, { sectorTimes, ...extra });
  const stats = buildPaceStats([
    sectors(101, 1, 92, [30, 31, 31]),
    sectors(102, 1, 91, [29.5, 30.5, 31]),
    sectors(103, 1, 93, [30.5, 31.5, 31]),
    sectors(201, 2, 90.5, [29, 30.5, 31]),
    sectors(202, 2, 90, [29.2, 30, 30.8]),
    sectors(301, 3, 89.5, [29.1, 29.9, 30.5]),
    sectors(302, 3, 89, [28.8, 30, 30.2]),
    sectors(303, 3, 88, [28, 30, 30], { isValid: false }),
    sectors(304, 3, 89.8, [29, 30.1, 30.7]),
  ], 3)!;

  test("excludes the invalid lap from counts, best lap and theoretical best", () => {
    expect(stats.lapCount).toBe(8);
    expect(stats.sessions).toHaveLength(3);
    expect(stats.best.lapId).toBe(302);
    expect(stats.theoretical!.total).toBeCloseTo(88.9, 9);
    expect(stats.theoretical!.gap).toBeCloseTo(0.1, 9);
    expect(stats.theoretical!.sectors.map((sector) => sector.lap.lapId)).toEqual([302, 301, 302]);
  });

  test("tracks each session's best, theoretical and time left on the table", () => {
    expect(stats.sessions.map((session) => session.best)).toEqual([91, 90, 89]);
    expect(stats.sessions[2].theoretical).toBeCloseTo(88.9, 9);
    expect(stats.sessions[2].leftOnTable).toBeCloseTo(0.1, 9);
    expect(paceTrend(stats.sessions, (session) => session.best, stats.best.lapTime)).toEqual({ overall: 89, change: -2, series: [91, 90, 89] });
  });
});

describe("paceTrend", () => {
  const sessions = buildPaceStats([
    lap(1, 1, 90, { sectorTimes: [30, 30, 30] }),
    lap(2, 2, 95),
    lap(3, 3, 89, { sectorTimes: [29, 30, 30] }),
  ], 3)!.sessions;

  test("reports the overall value and the change from the first session to the latest", () => {
    expect(paceTrend(sessions, (session) => session.sectorBests?.[0] ?? null, 29)).toEqual({ overall: 29, change: -1, series: [30, 29] });
  });

  test("has no change with a single session and is null without an overall value", () => {
    expect(paceTrend(sessions.slice(0, 1), (session) => session.best, 90)).toEqual({ overall: 90, change: null, series: [90] });
    expect(paceTrend(sessions.slice(1, 2), (session) => session.theoretical, null)).toBeNull();
  });
});
