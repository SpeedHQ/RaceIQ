import { describe, expect, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { RaceEngineerTriggerCatalog } from "@raceiq/live-engineer-core/race-engineer-triggers/catalog";
import type { LiveGapTrendData, LiveGapTrendNeighbour } from "@raceiq/shared/telemetry/live/gap-trend";
import type { RaceEngineerTriggerEventV1 } from "@raceiq/live-engineer-core/race-engineer-triggers/contracts";

const resolved = (semanticId: string, value: unknown): ResolvedValue<unknown> => ({
  semanticId, value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh",
  confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
  provenance: {} as ResolvedValue<unknown>["provenance"], schemaVersion: "test", limitations: [],
});

const harness = (simulator: GameId, base: Record<string, unknown>) => {
  const catalog = new RaceEngineerTriggerCatalog();
  let sequence = 0;
  const step = (seconds: number, overrides: Record<string, unknown> = {}, gapTrend?: LiveGapTrendData) => {
    const entries = Object.entries({ ...base, ...overrides });
    const source: LiveResolvedSemanticFrame = {
      simulator, sessionId: 1, streamId: "s", sequence: sequence++,
      observedAt: { domain: "wall-clock", milliseconds: seconds * 1000 },
      ids: entries.map(([id]) => id), values: entries.map(([id, value]) => resolved(id, value)),
    };
    return catalog.consume(source, undefined, gapTrend).events;
  };
  const keys = (events: readonly RaceEngineerTriggerEventV1[], family: string) => events.filter((event) => event.family === family).map((event) => event.eventKey);
  return { catalog, step, keys };
};

const race = { "session.session-type": "race", "race.is-race-on": true };

describe("LMU / AMS2 / iRacing Race Engineer families", () => {
  test("capabilities enable the families that have telemetry", () => {
    const lmu = new RaceEngineerTriggerCatalog().capabilities("lmu");
    for (const family of ["Position", "LapCounter", "LapTimes", "Opponents", "TyreMonitor", "FlagsMonitor", "ConditionsMonitor", "Timings"] as const) {
      expect(lmu[family].state).not.toBe("unavailable");
    }
    const ams2 = new RaceEngineerTriggerCatalog().capabilities("ams2");
    for (const family of ["Position", "LapCounter", "LapTimes", "TyreMonitor"] as const) expect(ams2[family].state).not.toBe("unavailable");
    for (const family of ["FlagsMonitor", "ConditionsMonitor", "Opponents", "Timings"] as const) expect(ams2[family].state).toBe("unavailable");
    const iracing = new RaceEngineerTriggerCatalog().capabilities("iracing");
    for (const family of ["LapTimes", "EngineMonitor"] as const) expect(iracing[family].state).not.toBe("unavailable");
  });

  test.each(["lmu", "ams2"] as const)("%s emits lap-completed from lap number alone", (game) => {
    const h = harness(game, { ...race, "timing.lap-number": 1 });
    expect(h.keys(h.step(0), "LapCounter")).toEqual([]);
    expect(h.keys(h.step(1, { "timing.lap-number": 2 }), "LapCounter")).toEqual(["lap-completed"]);
  });

  test.each(["lmu", "ams2", "iracing"] as const)("%s lap time gates on race.on-pit-road, not pit-status", (game) => {
    const h = harness(game, { "timing.lap-number": 1, "timing.last-lap": 0, "race.on-pit-road": false });
    h.step(0);
    const done = h.step(60, { "timing.lap-number": 2, "timing.last-lap": 90.5 }).filter((event) => event.family === "LapTimes");
    expect(done.map((event) => event.eventKey)).toEqual(["lap-completed"]);
    expect(done[0]!.evidenceSemanticIds).toContain("race.on-pit-road");
    expect(done[0]!.evidenceSemanticIds).not.toContain("race.pit-status");
    expect(h.keys(h.step(120, { "timing.lap-number": 3, "timing.last-lap": 91, "race.on-pit-road": true }), "LapTimes")).toEqual([]);
  });

  test.each(["lmu", "iracing"] as const)("%s emits pace-update from lap fraction", (game) => {
    const h = harness(game, { "timing.lap-number": 1, "timing.last-lap": 0, "timing.lap-fraction": 0.1, "timing.current-lap": 10, "race.on-pit-road": false });
    h.step(0);
    h.step(10, { "timing.lap-fraction": 0.6, "timing.current-lap": 46 });
    h.step(90, { "timing.lap-number": 2, "timing.last-lap": 90, "timing.lap-fraction": 0.1, "timing.current-lap": 5 });
    for (const lap of [3, 4]) {
      h.step(lap * 90, { "timing.lap-number": lap, "timing.last-lap": 90, "timing.lap-fraction": 0.1, "timing.current-lap": 5 });
    }
    h.step(5 * 90, { "timing.lap-number": 5, "timing.last-lap": 90, "timing.lap-fraction": 0.1, "timing.current-lap": 5 });
    const events = h.step(5 * 90 + 45, { "timing.lap-number": 5, "timing.lap-fraction": 0.6, "timing.current-lap": 44 });
    expect(h.keys(events, "LapTimes")).toEqual(["pace-update"]);
  });

  test("lmu position speaks only when class position equals overall position for every car", () => {
    const h = harness("lmu", { "race.race-position": 4, "race.competitor.position": [1, 2, 3, 4], "race.competitor.class-position": [1, 2, 3, 4] });
    h.step(0);
    expect(h.keys(h.step(1, { "race.race-position": 3 }), "Position")).toEqual(["position-changed"]);
    expect(h.keys(h.step(2, { "race.race-position": 2, "race.competitor.class-position": [1, 2, 1, 2] }), "Position")).toEqual([]);
  });

  test("ams2 position uses overall race position", () => {
    const h = harness("ams2", { "race.race-position": 5 });
    h.step(0);
    expect(h.keys(h.step(1, { "race.race-position": 4 }), "Position")).toEqual(["position-changed"]);
  });

  test.each(["lmu", "ams2"] as const)("%s tyre monitor reads surface temperature", (game) => {
    const tyres = (temperature: number, lap: number) => ({ "timing.lap-number": lap, "tire.temperature.surface.representative": [temperature, temperature, temperature, temperature], "race.on-pit-road": false });
    const h = harness(game, tyres(85, 1));
    h.step(0);
    expect(h.keys(h.step(60, tyres(120, 2)), "TyreMonitor")).toEqual(["tyres-hot"]);
    expect(h.keys(h.step(120, tyres(120, 3)), "TyreMonitor")).toEqual([]);
  });

  test("lmu flags map only genuinely signalled native values", () => {
    const calm = { "race.primary-flag": 0, "race.yellow-flag-state": 0, "race.sector-flags": [0, 0, 0], "race.on-pit-road": false };
    const h = harness("lmu", calm);
    h.step(0);
    const flag = (seconds: number, overrides: Record<string, unknown>) => h.step(seconds, overrides).filter((event) => event.family === "FlagsMonitor").map((event) => event.payload.current);
    expect(flag(1, { "race.yellow-flag-state": 3 })).toEqual([]);
    expect(flag(2, { "race.yellow-flag-state": 3 })).toEqual(["yellow"]);
    expect(flag(3, { "race.yellow-flag-state": 0 })).toEqual([]);
    expect(flag(4, { "race.yellow-flag-state": 0 })).toEqual(["green"]);
    expect(flag(5, { "race.primary-flag": 6 })).toEqual([]);
    expect(flag(6, { "race.primary-flag": 6 })).toEqual(["blue"]);
    expect(flag(7, { "race.yellow-flag-state": 7 })).toEqual(["red"]);
    expect(flag(8, { "race.yellow-flag-state": 0, "race.primary-flag": 3 })).toEqual([]);
  });

  test("lmu rain intensity emits rain-changed", () => {
    const h = harness("lmu", { "weather.rain-intensity": 0 });
    h.step(0);
    expect(h.keys(h.step(11, { "weather.rain-intensity": 0.7 }), "ConditionsMonitor")).toEqual(["rain-changed"]);
  });

  test("lmu opponents emit lap completion from car index and laps complete", () => {
    const h = harness("lmu", { "race.competitor.car-index": [3, 4], "race.competitor.laps-complete": [1, 1] });
    h.step(0);
    const events = h.step(1, { "race.competitor.laps-complete": [2, 1] });
    expect(events.filter((event) => event.family === "Opponents").map((event) => event.payload)).toEqual([{ competitorIndex: 3, lap: 2 }]);
  });

  test("iracing engine monitor runs without race.pit-status", () => {
    const h = harness("iracing", { "engine.coolant-temperature": 90, "race.on-pit-road": false });
    h.step(0);
    expect(h.keys(h.step(130, { "engine.coolant-temperature": 115 }), "EngineMonitor")).toEqual(["water-temperature-hot"]);
    expect(h.keys(h.step(140, { "engine.coolant-temperature": 90 }), "EngineMonitor")).toEqual(["water-temperature-clear"]);
  });

  test("lmu timings gate needs off pit road and no full course yellow", () => {
    const base = { ...race, "motion.speed": 50, "race.on-pit-road": false, "timing.gap.car-ahead": 1.2, "timing.gap.car-behind": 2.4, "race.yellow-flag-state": 0 };
    const neighbour = (gapS: number): LiveGapTrendNeighbour => ({ carId: null, gapS, direction: "closing", closingSPerS: 0.05, closingSPerLap: 4 });
    const trend: LiveGapTrendData = { version: 1, state: "live", ahead: neighbour(1.2), behind: null, carsAhead: [], trafficAhead: [], incidents: [] };
    expect(harness("lmu", base).catalog.capabilities("lmu").Timings.state).not.toBe("unavailable");
    const timings = (events: readonly RaceEngineerTriggerEventV1[]) => events.filter((event) => event.family === "Timings").map((event) => event.eventKey);
    const second = (overrides: Record<string, unknown>) => {
      const h = harness("lmu", base);
      h.step(0, {}, { ...trend, ahead: null });
      return timings(h.step(10, overrides, trend));
    };
    expect(second({})).toEqual(["gap-ahead-closing"]);
    expect(second({ "race.on-pit-road": true })).toEqual([]);
    expect(second({ "race.yellow-flag-state": 2 })).toEqual([]);
  });
});
