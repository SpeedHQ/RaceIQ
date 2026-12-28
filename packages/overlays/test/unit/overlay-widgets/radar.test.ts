import { describe, expect, it } from "bun:test";
import type { LiveRadarData } from "@raceiq/shared/telemetry/live/radar";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import { projectRadar } from "../../../ui/lib/overlay-widgets/radar";
import { makeFrame, makeSchema } from "../../support/overlay-widgets";

const schema = makeSchema(["motion.competitor.position-x"]);
const radar = (overrides: Partial<LiveRadarData>): LiveRadarData => ({
  version: 1, source: "positions", state: "live", rangeM: 20, player: { lengthM: 4.6, widthM: 1.9 }, beepFarM: 15, cars: [], left: 0, right: 0, ...overrides,
});
const project = (data: LiveRadarData | null | undefined) => projectRadar(makeFrame(schema, [], data === undefined ? {} : { radar: data }));

describe("radar projection", () => {
  it("places forward above centre and left of centre on screen", () => {
    const result = project(radar({ cars: [
      { id: "1", forwardM: 8, rightM: -3, headingRad: null, alongside: "none" },
      { id: "2", forwardM: -6, rightM: 2, headingRad: null, alongside: "none" },
    ] }));
    if (result.state !== "live") throw new Error("expected live");
    expect(result.cars[0]).toMatchObject({ x: -3, y: -8 });
    expect(result.cars[1]).toMatchObject({ x: 2, y: 6 });
  });

  it("rotates sprites by heading in degrees, null as 0, and tones by alongside", () => {
    const result = project(radar({ cars: [
      { id: "1", forwardM: 1, rightM: 1, headingRad: Math.PI / 2, alongside: "near" },
      { id: "2", forwardM: 1, rightM: 1, headingRad: null, alongside: "close" },
    ] }));
    if (result.state !== "live") throw new Error("expected live");
    expect(result.cars[0]).toMatchObject({ rotationDeg: 90, tone: "caution" });
    expect(result.cars[1]).toMatchObject({ rotationDeg: 0, tone: "critical" });
  });

  it("maps absent, null and waiting radar to status states", () => {
    expect(project(undefined)).toEqual({ state: "unsupported" });
    expect(project(null)).toEqual({ state: "unsupported" });
    expect(projectRadar(null)).toEqual({ state: "unsupported" });
    expect(project(radar({ state: "waiting" }))).toEqual({ state: "waiting" });
  });

  it("passes side counts through and keeps native-side without cars", () => {
    const result = project(radar({ source: "native-side", left: 2, right: 1 }));
    expect(result).toMatchObject({ state: "live", source: "native-side", left: 2, right: 1, cars: [] });
  });

  describe("driver risk", () => {
    const cars: LiveRadarData["cars"] = [
      { id: "1", forwardM: 1, rightM: 1, headingRad: null, alongside: "none" },
      { id: "2", forwardM: 2, rightM: 1, headingRad: null, alongside: "none" },
      { id: "3", forwardM: 3, rightM: 1, headingRad: null, alongside: "none" },
    ];
    const trend = (riskTracked: boolean, riskyCars: LiveGapTrendData["riskyCars"]) => ({ riskTracked, riskyCars }) as LiveGapTrendData;
    const flagged = (carId: string, level: "low" | "medium" | "high") => ({ carId, level, incidentCount: 1, trackCutCount: 0, driverName: null, carNumber: null });
    const risks = (gapTrend: LiveGapTrendData | undefined) => {
      const result = projectRadar(makeFrame(schema, [], { radar: radar({ cars }), ...(gapTrend ? { gapTrend } : {}) }));
      if (result.state !== "live") throw new Error("expected live");
      return result.cars.map((car) => car.risk);
    };

    it("maps each flagged level by competitor id and clean for tracked unflagged cars", () => {
      expect(risks(trend(true, [flagged("1", "high"), flagged("2", "low")]))).toEqual(["high", "low", "clean"]);
      expect(risks(trend(true, [flagged("3", "medium")]))).toEqual(["clean", "clean", "medium"]);
    });

    it("is null for every car when risk is untracked or gapTrend is absent", () => {
      expect(risks(trend(false, []))).toEqual([null, null, null]);
      expect(risks(undefined)).toEqual([null, null, null]);
    });
  });
});
