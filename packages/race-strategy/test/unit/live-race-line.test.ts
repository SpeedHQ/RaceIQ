import { expect, test } from "bun:test";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { AdaptivePitWindow } from "@raceiq/race-strategy-core/contracts/strategy-adherence";
import { buildRaceLine, isRaceSession, placeLabelsBelow, placeTimelineLabels, type RaceLineInput } from "../../ui/live-race-line";
import { planStint, racePlan } from "../support/planner-ui";
import { execution, pitStop } from "../support/strategy-ui";

const pit = (overrides: Partial<LivePitData> = {}) => ({
  fuelLapsRemaining: 6, pitInLaps: 6, limitedBy: "fuel", raceLapsRemaining: null, raceLapsRemainingSource: null, fuelToAdd: null, pitRequired: null, ...overrides,
}) as LivePitData;
const pitWindow = (state: AdaptivePitWindow["state"], earliestLap = 4, latestLap = 5) => ({ state, earliestLap, latestLap }) as AdaptivePitWindow;
const line = (overrides: Partial<RaceLineInput> = {}) => buildRaceLine({
  lap: 3, lapShare: 0.5, race: true, inPit: false, refuels: true, pit: pit(), pitFuelUnit: "tankFraction", plan: racePlan(), planFuel: 0.3,
  execution: execution(), pitStops: [], window: pitWindow("upcoming"), tireCliffLaps: null, tireDeadLaps: null, fullTankLaps: null, ...overrides,
});
const lastStint = { lap: 7, window: null, execution: execution({ currentPlanStintIndex: 1, stops: [pitStop()], remainingStopLaps: [] }) };

test("before the stop, the call and the line name the same lap", () => {
  const result = line();
  expect(result.call).toEqual({ phase: "before", stopLap: 5, laps: 2 });
  expect(result.stops.map(({ lap, state }) => [lap, state])).toEqual([[5, "next"]]);
  expect(result.windows).toEqual([{ from: 4, to: 5 }]);
  expect([result.finishLap, result.end]).toEqual([10, 11]);
  expect(result.fuelLimit).toEqual({ position: 9.5, lap: 9, laps: 6, margin: 3.5 });
});

test("the call follows the window, then the stop lap", () => {
  expect(line({ lap: 4, window: pitWindow("open") }).call).toEqual({ phase: "open", stopLap: 5, laps: 1 });
  expect(line({ lap: 5, window: pitWindow("open") }).call.phase).toBe("due");
  const overdue = line({ window: pitWindow("overdue") });
  expect(overdue.call).toEqual({ phase: "due", stopLap: 3, laps: 0 });
  expect(overdue.stops[0]!.lap).toBe(3);
});

test("the service stays the same while the lap count and the recorded stop catch up in the pits", () => {
  const visits = [
    line({ inPit: true, lap: 5 }),
    line({ inPit: true, lap: 6 }),
    line({ inPit: true, lap: 6, execution: execution({ currentPlanStintIndex: 1, stops: [pitStop()], remainingStopLaps: [] }) }),
  ];
  for (const { call } of visits) {
    if (call.phase !== "pit") throw new Error(`Expected a pit visit, got ${call.phase}`);
    expect(call.service.changeTires).toBe(true);
    expect(call.service.fuel!.amount).toBeCloseTo(0.2);
  }
});

test("the last stint counts laps to the finish and says how far the fuel falls short", () => {
  expect(line(lastStint).call).toEqual({ phase: "last", laps: 4 });
  expect(line({ ...lastStint, pit: pit({ fuelLapsRemaining: 2 }) }).fuelLimit).toMatchObject({ lap: 9, margin: -1.5 });
  expect(line({ pit: pit({ fuelLapsRemaining: 1 }) }).fuelLimit!.margin).toBe(-1.5);
});

test("without a plan the pit data decides", () => {
  const free = (data: Partial<LivePitData>) => line({ plan: null, execution: null, window: null, planFuel: null, pit: pit(data) });
  expect(free({ pitInLaps: 4 })).toMatchObject({ call: { phase: "estimate", laps: 4, limitedBy: "fuel" }, pitBy: 6, stops: [] });
  expect(free({ pitInLaps: 0.4 }).call.phase).toBe("due");
  expect(free({ pitRequired: false })).toMatchObject({ call: { phase: "last" }, pitBy: null });
  expect(free({ pitInLaps: null, fuelLapsRemaining: null })).toMatchObject({ call: { phase: "unknown" }, fuelLimit: null });
});

test("without a plan the pit range runs from the tire cliff to the last lap before a tire is dead or the fuel ends", () => {
  const free = (overrides: Partial<RaceLineInput>, data: Partial<LivePitData> = {}) => line({
    plan: null, execution: null, window: null, planFuel: null, tireDeadLaps: 12, pit: pit({ pitInLaps: 4, limitedBy: "tires", fuelLapsRemaining: 9, ...data }), ...overrides,
  });
  expect(free({})).toMatchObject({ call: { phase: "estimate", laps: 4, window: { from: 6, to: 11 } }, pitBy: 6, windows: [{ from: 6, to: 11 }] });
  expect(free({ refuels: false }).windows).toEqual([{ from: 6, to: 14 }]);
  expect(free({}, { raceLapsRemaining: 7 }).windows).toEqual([{ from: 6, to: 8 }]);
  expect(free({}, { pitInLaps: 0 })).toMatchObject({ call: { phase: "estimate", laps: 8.5 }, pitBy: 11, windows: [{ from: 3, to: 11 }] });
  expect(free({ tireDeadLaps: 1 }, { pitInLaps: 0 }).call.phase).toBe("due");
});

test("without a plan the fuel range starts where a full tank reaches the finish", () => {
  const free = (fullTankLaps: number | null) => line({ plan: null, execution: null, window: null, planFuel: null, fullTankLaps, pit: pit({ pitInLaps: 6, limitedBy: "fuel", raceLapsRemaining: 18 }) });
  expect(free(15)).toMatchObject({ call: { laps: 6, window: { from: 5, to: 8 } }, pitBy: 8 });
  expect(free(10).windows).toEqual([]);
  expect(free(null).windows).toEqual([]);
});

test("laps to go is the count the race status shows, and the finish mark agrees", () => {
  const { call, finishLap } = line({ plan: null, execution: null, window: null, planFuel: null, pit: pit({ raceLapsRemaining: 3, raceLapsRemainingSource: "laps", pitRequired: false }) });
  expect(call).toEqual({ phase: "last", laps: 3 });
  expect(finishLap).toBe(5);
});

test("practice shows laps of fuel, no stops and no finish", () => {
  expect(line({ race: false })).toMatchObject({ call: { phase: "practice", laps: 6 }, stops: [], finishLap: null });
  expect(["Race", "race-2", "Race 1", undefined, 10].map(isRaceSession)).toEqual([true, true, true, true, true]);
  expect(["Practice", "qualifying-1", "time-trial", "Hotlap"].map(isRaceSession)).toEqual([false, false, false, false]);
});

test("a timed race has a finish only once the server estimates it", () => {
  const plan = racePlan({ raceLength: { mode: "time", durationSeconds: 600, averageLapSeconds: 60 } });
  expect(line({ plan }).finishLap).toBeNull();
  expect(line({ plan, pit: pit({ raceLapsRemaining: 6.2, raceLapsRemainingSource: "time" }) }).finishLap).toBe(9);
});

test("a long race keeps every stop in order", () => {
  const plan = racePlan({ totalLaps: 120, stints: [24, 48, 72, 96, 120].map((endLap) => ({ ...planStint(endLap), evidence: null })) });
  const result = line({ plan, execution: execution({ remainingStopLaps: [24, 48, 72, 96] }) });
  expect(result.stops.map(({ lap, state }) => [lap, state])).toEqual([[24, "next"], [48, "later"], [72, "later"], [96, "later"]]);
  expect(result.end).toBe(121);
});

test("the tire limits are where the first tire reaches each threshold, and the current lap once it has", () => {
  expect(line({ tireCliffLaps: 2, tireDeadLaps: 4.6 }).tireLimits).toEqual([{ kind: "cliff", position: 5.5, lap: 5 }, { kind: "dead", position: 8.1, lap: 8 }]);
  expect(line({ tireCliffLaps: 0, tireDeadLaps: null }).tireLimits).toEqual([{ kind: "cliff", position: 3.5, lap: 3 }]);
});

test("crowded labels use the second row, then only the next stop keeps its label", () => {
  const label = (id: string, x: number) => ({ id, x, width: 100 });
  expect([...placeTimelineLabels([label("a", 0), label("b", 50), label("c", 200)], ["b"])]).toEqual([["a", 0], ["b", 1], ["c", 0]]);
  expect(Object.fromEntries(placeTimelineLabels([label("a", 0), label("b", 50), label("c", 90)], ["b"]))).toEqual({ a: null, b: 0, c: null });
});

test("labels below the line share a row unless a label or a line would run through another", () => {
  const label = (id: string, x: number, opensLeft = false) => ({ id, x, width: 100, opensLeft });
  const rowsOf = (...labels: Parameters<typeof placeLabelsBelow>[0]) => Object.fromEntries(placeLabelsBelow(labels));
  expect(rowsOf(label("dead", 900, true), label("fuel", 400), label("cliff", 200), label("now", 50))).toEqual({ dead: 0, fuel: 0, cliff: 0, now: 0 });
  expect(rowsOf(label("dead", 500, true), label("fuel", 300), label("cliff", 250))).toEqual({ dead: 0, fuel: 0, cliff: 1 });
  expect(rowsOf(label("fuel", 300), label("cliff", 300), label("now", 260))).toEqual({ fuel: 0, cliff: 1, now: 2 });
});
