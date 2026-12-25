import { describe, expect, it } from "bun:test";
import type { LiveTelemetryFrameMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { LiveGapTrendData, LiveRiskyCar } from "@raceiq/shared/telemetry/live/gap-trend";
import { projectRelative, trendOutcome } from "../../../ui/lib/overlay-widgets/relative";
import { makeFrame, makeSchema } from "../../support/overlay-widgets";

describe("relative projection", () => {
  it("is unsupported when no native gap channel is defined", () => {
    const acc = makeSchema(["race.race-position", "race.competitor.position"], "acc");
    expect(projectRelative(acc, makeFrame(acc, [2, [1, 2, 3]]))).toEqual({ state: "unsupported" });
    const unavailable = makeSchema([{ id: "timing.gap-ahead-ms", unit: "ms", mappingStatus: "unavailable" }, { id: "timing.gap-behind-ms", unit: "ms", mappingStatus: "unavailable" }]);
    expect(projectRelative(unavailable, makeFrame(unavailable, [1000, 2000]))).toEqual({ state: "unsupported" });
  });

  it("F1: shows the cars directly ahead and behind with native gaps and names", () => {
    const schema = makeSchema(["race.race-position", "race.competitor.position", "race.competitor.driver-name", "timing.competitor.gap-to-ahead"], "f1-2025");
    const frame = makeFrame(schema, [3, [3, 1, 2, 4], ["Me", "Lead", "Second", "Fourth"], [0.8, 0, 1.25, 2.5]]);
    const result = projectRelative(schema, frame);
    expect(result.state).toBe("live");
    if (result.state !== "live") return;
    expect(result.rows.map((row) => [row.role, row.position, row.name, row.gapS])).toEqual([
      ["ahead", 2, "Second", -0.8],
      ["player", 3, "Me", undefined],
      ["behind", 4, "Fourth", 2.5],
    ]);
  });

  it("F1: leader has no ahead row; duplicate player positions or missing position wait", () => {
    const schema = makeSchema(["race.race-position", "race.competitor.position", "timing.competitor.gap-to-ahead"], "f1-2025");
    const leader = projectRelative(schema, makeFrame(schema, [1, [1, 2], [0, 1.5]]));
    expect(leader.state === "live" && leader.rows.map((row) => row.role)).toEqual(["player", "behind"]);
    expect(projectRelative(schema, makeFrame(schema, [2, [1, 2, 2], [0, 1, 2]]))).toEqual({ state: "waiting" });
    expect(projectRelative(schema, makeFrame(schema, [undefined, [1, 2], [0, 1]]))).toEqual({ state: "waiting" });
  });

  it("LMU: keeps the native negative gap ahead and drops an empty side", () => {
    const schema = makeSchema([{ id: "timing.gap.car-ahead", unit: "s" }, { id: "timing.gap.car-behind", unit: "s" }, { id: "race.competitor.position", unit: null }], "lmu");
    expect(projectRelative(schema, makeFrame(schema, [-2.34, 2.59, [1, 2]]))).toMatchObject({ state: "live", rows: [{ role: "ahead", gapS: -2.34 }, { role: "behind", gapS: 2.59 }] });
    expect(projectRelative(schema, makeFrame(schema, [0, 2.59, [1, 2]]))).toMatchObject({ state: "live", rows: [{ gapS: undefined }, { gapS: 2.59 }] });
    expect(projectRelative(schema, makeFrame(schema, [0, 0, [1]]))).toEqual({ state: "waiting" });
  });

  it("AC Evo: two role rows, ahead negative, converted from the declared unit; no names", () => {
    const schema = makeSchema([{ id: "timing.gap-ahead-ms", unit: "ms" }, { id: "timing.gap-behind-ms", unit: "ms" }], "ac-evo");
    const result = projectRelative(schema, makeFrame(schema, [1500, 2250]));
    expect(result).toEqual({ state: "live", rows: [
      { key: "ahead", role: "ahead", gapS: -1.5, isPlayer: false, risk: null },
      { key: "behind", role: "behind", gapS: 2.25, isPlayer: false, risk: null },
    ] });
    const seconds = makeSchema([{ id: "timing.gap-ahead-ms", unit: "s" }, { id: "timing.gap-behind-ms", unit: "s" }], "ac-evo");
    expect(projectRelative(seconds, makeFrame(seconds, [1.5, undefined]))).toMatchObject({ state: "live", rows: [{ gapS: -1.5 }, { gapS: undefined }] });
    expect(projectRelative(seconds, makeFrame(seconds, [undefined, undefined]))).toEqual({ state: "waiting" });
    const unknownUnit = makeSchema([{ id: "timing.gap-ahead-ms", unit: "laps" }], "ac-evo");
    expect(projectRelative(unknownUnit, makeFrame(unknownUnit, [1]))).toEqual({ state: "waiting" });
  });

  it("iRacing: orders by native relative gap, drops null gaps and pace car, keeps player in place", () => {
    const schema = makeSchema([
      "race.race-position", "race.competitor.position", "race.competitor.driver-name", "race.competitor.is-pace-car", "timing.competitor.relative-gap",
    ], "iracing");
    const frame = makeFrame(schema, [
      5,
      [1, 4, 5, 6, 7, 0, 8],
      ["Far", "Near", "Me", "Behind", "Pace", "Gone", "Back2"],
      [false, false, false, false, true, false, false],
      [-12.5, -1.2, 0, 2.4, 0.1, null, 9.9],
    ]);
    const result = projectRelative(schema, frame);
    expect(result.state).toBe("live");
    if (result.state !== "live") return;
    expect(result.rows.map((row) => [row.name, row.gapS, row.isPlayer])).toEqual([
      ["Far", -12.5, false], ["Near", -1.2, false], ["Me", 0, true], ["Behind", 2.4, false], ["Back2", 9.9, false],
    ]);
  });

  it("iRacing: keeps only the nearest three each side and waits when nothing has a gap", () => {
    const schema = makeSchema(["timing.competitor.relative-gap", "race.competitor.driver-name"], "iracing");
    const gaps = [-5, -4, -3, -2, -1, 1, 2, 3, 4, 5];
    const names = gaps.map((gap) => `car${gap}`);
    const result = projectRelative(schema, makeFrame(schema, [gaps, names]));
    expect(result.state === "live" && result.rows.map((row) => row.gapS)).toEqual([-3, -2, -1, 1, 2, 3]);
    expect(projectRelative(schema, makeFrame(schema, [[null, null], ["a", "b"]]))).toEqual({ state: "waiting" });
    expect(projectRelative(schema, makeFrame(schema, [undefined, undefined]))).toEqual({ state: "waiting" });
  });

  it("withholds channels flagged stale by the resolver", () => {
    const schema = makeSchema([{ id: "timing.gap-ahead-ms", unit: "ms" }], "ac-evo");
    const frame = { ...makeFrame(schema, [1000]), freshness: { 0: "stale" } } as LiveTelemetryFrameMessageV1;
    expect(projectRelative(schema, frame)).toEqual({ state: "waiting" });
  });

  describe("gap trend", () => {
    const f1Schema = makeSchema(["race.race-position", "race.competitor.position", "race.competitor.driver-name", "timing.competitor.gap-to-ahead"], "f1-2025");
    const f1Values = [3, [3, 1, 2, 4], ["Me", "Lead", "Second", "Fourth"], [0.8, 0, 1.25, 2.5]];
    const trendOf = (carId: string | null, direction: "closing" | "opening" | "stable" | null, closingSPerLap: number | null = 0.3) => ({ carId, gapS: 1, direction, closingSPerLap, closingSPerS: null });
    const gapTrend = (ahead: LiveGapTrendData["ahead"], behind: LiveGapTrendData["behind"]): LiveGapTrendData => ({ version: 1, state: "live", ahead, behind, carsAhead: [], trafficAhead: [], carsCloseAhead: 0, incidents: [], riskTracked: false, riskyCars: [] });
    const rowsFor = (context: Parameters<typeof makeFrame>[2]) => {
      const result = projectRelative(f1Schema, makeFrame(f1Schema, f1Values, context));
      if (result.state !== "live") throw new Error("expected live");
      return result.rows;
    };

    it("U2: colour follows the player's outcome, not the raw direction", () => {
      const rows = rowsFor({ gapTrend: gapTrend(trendOf("2", "closing"), trendOf("3", "closing", 0.4)) });
      expect(rows.map((row) => row.trend && trendOutcome(row.trend))).toEqual(["gaining", undefined, "losing"]);
      const opened = rowsFor({ gapTrend: gapTrend(trendOf("2", "opening", -0.2), trendOf("3", "opening", -0.2)) });
      expect(opened.map((row) => row.trend && trendOutcome(row.trend))).toEqual(["losing", undefined, "gaining"]);
      const steady = rowsFor({ gapTrend: gapTrend(trendOf("2", "stable", 0), null) })[0]?.trend;
      expect(steady && trendOutcome(steady)).toBe("stable");
    });

    it("U1: the trend values land on the matching side", () => {
      const rows = rowsFor({ gapTrend: gapTrend(trendOf("2", "closing", 0.3), trendOf("3", "opening", -0.1)) });
      expect(rows[0]?.trend).toMatchObject({ side: "ahead", carId: "2", closingSPerLap: 0.3 });
      expect(rows[2]?.trend).toMatchObject({ side: "behind", carId: "3", closingSPerLap: -0.1 });
    });

    it("U3: absent, null or empty trends leave rows untouched; direction null yields no outcome", () => {
      const plain = rowsFor({});
      expect(plain.every((row) => row.trend === undefined)).toBe(true);
      expect(rowsFor({ gapTrend: null })).toEqual(plain);
      expect(rowsFor({ gapTrend: gapTrend(null, null) })).toEqual(plain);
      const unknown = rowsFor({ gapTrend: gapTrend(trendOf("2", null, null), null) })[0]?.trend;
      expect(unknown && trendOutcome(unknown)).toBeNull();
    });

    it("U4: a trend for another car is not shown on the displayed row", () => {
      const rows = rowsFor({ gapTrend: gapTrend(trendOf("9", "closing"), trendOf("2", "opening")) });
      expect(rows.every((row) => row.trend === undefined)).toBe(true);
    });

    it("AC Evo: role rows take the trend with a null carId", () => {
      const schema = makeSchema([{ id: "timing.gap-ahead-ms", unit: "ms" }, { id: "timing.gap-behind-ms", unit: "ms" }], "ac-evo");
      const result = projectRelative(schema, makeFrame(schema, [1500, 2250], { gapTrend: gapTrend(trendOf(null, "closing"), trendOf("5", "closing")) }));
      expect(result.state === "live" && result.rows.map((row) => row.trend?.side)).toEqual(["ahead", undefined]);
    });

    it("AC Evo: zero native gaps are replaced by the derived gaps and their trend", () => {
      const schema = makeSchema([{ id: "timing.gap-ahead-ms", unit: "ms" }, { id: "timing.gap-behind-ms", unit: "ms" }], "ac-evo");
      const project = (ahead: LiveGapTrendData["ahead"], behind: LiveGapTrendData["behind"]) =>
        projectRelative(schema, makeFrame(schema, [0, 0], { gapTrend: gapTrend(ahead, behind) }));
      const both = project({ ...trendOf("4", "closing"), gapS: 1.2 }, { ...trendOf("7", "opening"), gapS: 3.4 });
      if (both.state !== "live") throw new Error("expected live");
      expect(both.rows.map((row) => [row.role, row.gapS, row.trend?.carId])).toEqual([["ahead", -1.2, "4"], ["behind", 3.4, "7"]]);
      const onlyBehind = project(null, { ...trendOf("7", null), gapS: 3.4 });
      expect(onlyBehind.state === "live" && onlyBehind.rows.map((row) => row.gapS)).toEqual([undefined, 3.4]);
      expect(project(null, null)).toEqual({ state: "waiting" });
    });

    it("iRacing: only the nearest ahead / behind car carries the trend", () => {
      const schema = makeSchema(["timing.competitor.relative-gap", "race.competitor.position", "race.race-position"], "iracing");
      const values = [[-2, -0.5, 0, 0.7, 1.9], [1, 2, 3, 4, 5], 3];
      const result = projectRelative(schema, makeFrame(schema, values, { gapTrend: gapTrend(trendOf("1", "closing"), trendOf("3", "closing")) }));
      if (result.state !== "live") throw new Error("expected live");
      expect(result.rows.map((row) => [row.key, row.trend?.side])).toEqual([
        ["car-0", undefined], ["car-1", "ahead"], ["car-2", undefined], ["car-3", "behind"], ["car-4", undefined],
      ]);
      const far = projectRelative(schema, makeFrame(schema, values, { gapTrend: gapTrend(trendOf("0", "closing"), null) }));
      expect(far.state === "live" && far.rows.every((row) => row.trend === undefined)).toBe(true);
    });
  });

  describe("driver risk", () => {
    const acEvo = makeSchema([{ id: "timing.gap-ahead-ms", unit: "ms" }, { id: "timing.gap-behind-ms", unit: "ms" }], "ac-evo");
    const neighbour = (carId: string | null) => ({ carId, gapS: 1, direction: null, closingSPerLap: null, closingSPerS: null });
    const risky = (carId: string, level: LiveRiskyCar["level"]): LiveRiskyCar => ({ carId, level, incidentCount: 1, trackCutCount: 0, driverName: null, carNumber: null });
    const trend = (riskTracked: boolean, riskyCars: readonly LiveRiskyCar[], aheadId: string | null = "1", behindId: string | null = "2"): LiveGapTrendData => ({
      version: 1, state: "live", ahead: neighbour(aheadId), behind: neighbour(behindId), carsAhead: [], trafficAhead: [], carsCloseAhead: 0, incidents: [], riskTracked, riskyCars,
    } as LiveGapTrendData);
    const risks = (gapTrend: LiveGapTrendData | undefined) => {
      const result = projectRelative(acEvo, makeFrame(acEvo, [1500, 2250], gapTrend ? { gapTrend } : {}));
      if (result.state !== "live") throw new Error("expected live");
      return result.rows.map((row) => row.risk);
    };

    it("RISK-5: a tracked car with no flags is clean", () => {
      expect(risks(trend(true, []))).toEqual(["clean", "clean"]);
    });

    it("RISK-1: each flagged level lands on its matching row", () => {
      expect(risks(trend(true, [risky("1", "low"), risky("2", "high")]))).toEqual(["low", "high"]);
      expect(risks(trend(true, [risky("1", "medium")]))).toEqual(["medium", "clean"]);
    });

    it("RISK-4: untracked risk or missing gapTrend is null, never clean", () => {
      expect(risks(trend(false, []))).toEqual([null, null]);
      expect(risks(undefined)).toEqual([null, null]);
    });

    it("rows without a car identity have no risk", () => {
      expect(risks(trend(true, [risky("1", "high")], null, "2"))).toEqual([null, "clean"]);
    });

    it("iRacing: rows match riskyCars by car index and the player has no risk", () => {
      const schema = makeSchema(["timing.competitor.relative-gap", "race.competitor.position", "race.race-position"], "iracing");
      const result = projectRelative(schema, makeFrame(schema, [[-2, -0.5, 0, 0.7], [1, 2, 3, 4], 3], { gapTrend: trend(true, [risky("1", "medium"), risky("2", "high")], null, null) }));
      if (result.state !== "live") throw new Error("expected live");
      expect(result.rows.map((row) => [row.key, row.risk])).toEqual([["car-0", "clean"], ["car-1", "medium"], ["car-2", null], ["car-3", "clean"]]);
    });
  });
});
