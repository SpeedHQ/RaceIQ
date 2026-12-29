import { describe, expect, test } from "bun:test";
import { renderRaceEngineerEvent } from "../../src/live-engineer-renderer";
import { raceEventSource } from "@raceiq/live-engineer-core/race-events/contracts";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { GapTrendTracker } from "../../src/gap-trend";

const resolved = (semanticId: string, value: unknown): ResolvedValue<unknown> => ({
  semanticId, value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh",
  confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
  provenance: {} as never, schemaVersion: "test", limitations: [],
});

interface IracingScene {
  keys: number[];
  last?: number[];
  best?: number[];
  valid?: boolean[];
  classes?: string[];
  gapByCar: Record<number, number>;
  playerLast?: number;
  playerBest?: number;
}

/** iRacing: relative-gap is indexed by CarIdx, per-car timing arrays are compact and aligned to race.competitor.car-index. */
function iracingFrame(scene: IracingScene, seconds: number): LiveResolvedSemanticFrame {
  const gaps = Array.from({ length: 8 }, (_, carIdx) => scene.gapByCar[carIdx] ?? Number.NaN);
  const entries: [string, unknown][] = [
    ["race.pit-status", "out"], ["race.on-pit-road", false],
    ["identity.player-car-index", 0],
    ["race.competitor.car-index", scene.keys],
    ["timing.competitor.relative-gap", gaps],
    ["race.competitor.is-pace-car", gaps.map(() => false)],
    ["race.competitor.pit-status", gaps.map(() => false)],
  ];
  if (scene.last) entries.push(["timing.competitor.last-lap-time", scene.last]);
  if (scene.best) entries.push(["timing.competitor.best-lap-time", scene.best]);
  if (scene.valid) entries.push(["timing.competitor.last-lap-valid", scene.valid]);
  if (scene.classes) {
    entries.push(["race.competitor.car-class-id", scene.classes], ["identity.player-car-class-id", scene.classes[scene.keys.indexOf(0)]]);
  }
  if (scene.playerLast !== undefined) entries.push(["timing.last-lap", scene.playerLast]);
  if (scene.playerBest !== undefined) entries.push(["timing.best-lap", scene.playerBest]);
  return {
    simulator: "iracing", sessionId: 1, streamId: "s", sequence: Math.round(seconds * 10),
    observedAt: { domain: "wall-clock", milliseconds: seconds * 1000 },
    ids: entries.map(([id]) => id),
    values: entries.map(([id, value]) => resolved(id, value)),
  };
}

const feed = (scene: IracingScene, tracker = new GapTrendTracker(), seconds = 0) => tracker.feed(iracingFrame(scene, seconds), seconds * 1000);

// keys [2, 0, 1]: car 2 is behind (+3 s), car 0 is the player, car 1 is ahead (-2 s).
const base: IracingScene = {
  keys: [2, 0, 1],
  gapByCar: { 0: 0, 1: -2, 2: 3 },
  last: [92.4, 91, 90.6],
  best: [90.9, 90.5, 90.1],
  playerLast: 91,
  playerBest: 90.5,
};

describe("native lap pace (IA1)", () => {
  test("neighbours carry the game's own lap times, looked up by car index", () => {
    const result = feed(base);
    expect(result?.ahead).toMatchObject({ carId: "1", pace: { lastLapS: 90.6, bestLapS: 90.1, source: "native" } });
    expect(result?.ahead?.pace?.lastLapDeltaS).toBeCloseTo(-0.4, 9);
    expect(result?.ahead?.pace?.bestLapDeltaS).toBeCloseTo(-0.4, 9);
    expect(result?.behind).toMatchObject({ carId: "2", pace: { lastLapS: 92.4, bestLapS: 90.9, source: "native" } });
    expect(result?.behind?.pace?.lastLapDeltaS).toBeCloseTo(1.4, 9);
    expect(result?.playerPace).toEqual({ lastLapS: 91, bestLapS: 90.5, lastLapDeltaS: null, bestLapDeltaS: null, source: "native" });
  });

  test("fastestLap is the quickest valid best lap in the session", () => {
    expect(feed(base)?.fastestLap).toMatchObject({ carId: "1", lapS: 90.1, isPlayer: false, scope: "overall", source: "native" });
    expect(feed({ ...base, best: [90.9, 89.9, 90.1], playerBest: 89.9 })?.fastestLap).toMatchObject({ carId: "0", isPlayer: true });
  });

  test("E7: with several classes the fastest lap is scoped to the player's class", () => {
    const result = feed({ ...base, classes: ["GT3", "LMP2", "LMP2"], best: [85, 90.5, 90.1] });
    expect(result?.fastestLap).toMatchObject({ carId: "1", lapS: 90.1, scope: "class" });
  });

  test("E7: a single class stays overall", () => {
    expect(feed({ ...base, classes: ["LMP2", "LMP2", "LMP2"] })?.fastestLap?.scope).toBe("overall");
  });

  test("E10: sentinel and non-finite lap times are never reported", () => {
    const result = feed({ ...base, last: [0, 91, -1], best: [Number.NaN, 90.5, 0] });
    expect(result?.ahead?.pace).toBeNull();
    expect(result?.behind?.pace).toBeNull();
    expect(result?.fastestLap).toBeNull();
  });

  test("E10: a car with a best but no last lap reports only the best", () => {
    const result = feed({ ...base, last: [0, 91, 0] });
    expect(result?.ahead?.pace).toMatchObject({ lastLapS: null, bestLapS: 90.1, lastLapDeltaS: null });
    expect(result?.ahead?.pace?.bestLapDeltaS).toBeCloseTo(-0.4, 9);
  });

  test("E6: an invalid last lap is not reported as the best lap", () => {
    const result = feed({ ...base, last: [92.4, 91, 90.1], best: [90.9, 90.5, 90.1], valid: [true, true, false] });
    expect(result?.ahead?.pace?.bestLapS).toBeNull();
    expect(result?.fastestLap).toMatchObject({ carId: "0", lapS: 90.5 });
  });

  test("E6: the remembered valid best is kept when a later lap is invalid", () => {
    const tracker = new GapTrendTracker();
    feed({ ...base, best: [90.9, 90.5, 90.4], last: [92.4, 91, 90.4], valid: [true, true, true] }, tracker, 0);
    const result = feed({ ...base, best: [90.9, 90.5, 89.0], last: [92.4, 91, 89.0], valid: [true, true, false] }, tracker, 1);
    expect(result?.ahead?.pace?.bestLapS).toBe(90.4);
  });

  test("E9: when the car ahead changes, pace follows the new neighbour", () => {
    const tracker = new GapTrendTracker();
    expect(feed(base, tracker, 0)?.ahead?.pace?.lastLapS).toBe(90.6);
    const swapped = feed({ ...base, gapByCar: { 0: 0, 1: 5, 2: -1.5 } }, tracker, 1);
    expect(swapped?.ahead).toMatchObject({ carId: "2", pace: { lastLapS: 92.4 } });
    expect(swapped?.behind).toMatchObject({ carId: "1", pace: { lastLapS: 90.6 } });
  });

  test("E1: a source without per-car lap times reports no neighbour pace and no fastest lap", () => {
    const { last: _last, best: _best, ...bare } = base;
    const result = feed({ ...bare, playerLast: undefined, playerBest: undefined });
    expect(result?.ahead?.pace).toBeNull();
    expect(result?.behind?.pace).toBeNull();
    expect(result?.playerPace).toBeNull();
    expect(result?.fastestLap).toBeNull();
  });
});

describe("lap-pace-neighbour wording", () => {
  const say = (payload: Record<string, string | number>) => renderRaceEngineerEvent({
    eventKey: "lap-pace-neighbour", family: "Timings", eventId: "test/lap-pace-neighbour", sessionId: "test", timelineEpoch: 1,
    sourceSequence: 1, sessionTimeMs: 10_000, source: raceEventSource("Timings"), payload, evidenceSemanticIds: [],
  });

  test("names the side and direction, and hedges derived timing", () => {
    expect(say({ side: "ahead", deltaS: -0.4, source: "native" })?.text).toBe("The car ahead was four tenths faster that lap.");
    expect(say({ side: "behind", deltaS: 0.6, source: "native" })?.text).toBe("The car behind was six tenths slower that lap.");
    expect(say({ side: "ahead", deltaS: -0.4, source: "derived" })?.text).toBe("The car ahead looked about four tenths faster that lap.");
  });

  test("renders nothing without a usable delta", () => {
    expect(say({ side: "ahead", deltaS: 0, source: "native" })).toBeNull();
  });
});

describe("pace corner cases through the tracker", () => {
  test("E6: an invalid 89.0 lap followed by a valid 90.8 lap gives a best of 90.8", () => {
    const tracker = new GapTrendTracker();
    feed({ ...base, last: [92.4, 91, 89.0], best: [90.9, 90.5, 89.0], valid: [true, true, false] }, tracker, 0);
    const result = feed({ ...base, last: [92.4, 91, 90.8], best: [90.9, 90.5, 89.0], valid: [true, true, true] }, tracker, 1);
    expect(result?.ahead?.pace?.bestLapS).toBe(90.8);
    expect(result?.fastestLap).toMatchObject({ carId: "0", lapS: 90.5 });
  });

  test("E8: without a player lap the deltas are null and the neighbour times still show", () => {
    const result = feed({ ...base, playerLast: undefined, playerBest: undefined, last: [92.4, 0, 90.6], best: [90.9, 0, 90.1] });
    expect(result?.playerPace).toBeNull();
    expect(result?.ahead?.pace).toMatchObject({ lastLapS: 90.6, bestLapS: 90.1, lastLapDeltaS: null, bestLapDeltaS: null });
    expect(result?.behind?.pace).toMatchObject({ lastLapS: 92.4, lastLapDeltaS: null });
  });
});
