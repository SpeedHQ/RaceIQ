import { describe, expect, test } from "bun:test";
import { RaceEventDetector } from "@raceiq/live-engineer-core/race-events/detector";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveGapTrendData, LiveGapTrendNeighbour, LiveTrackIncident } from "@raceiq/shared/telemetry/live/gap-trend";
import { RaceEventFrame } from "../../../src/race-events/frame";
import { createPreviousValueState, type PreviousValueState } from "@raceiq/live-engineer-core/race-events/common";
import type { RaceEventDetectFunction } from "@raceiq/live-engineer-core/race-events/contracts";
import { AccBroadcastState } from "@raceiq/capture-formats/acc/broadcast-state";
import type { AccBroadcastCar } from "@raceiq/shared/telemetry/acc-broadcast";
import { familyTrigger } from "../../../src/race-events/dispatch";
const noEvents: RaceEventDetectFunction<PreviousValueState> = () => null;
const triggerDriverSwaps = familyTrigger("DriverSwaps");
const triggerRatings = noEvents;
const triggerTimings = familyTrigger("Timings");
const triggerWatchedOpponents = noEvents;

const neighbour = (carId: string | null, gapS: number, direction: LiveGapTrendNeighbour["direction"], closingSPerLap: number | null, closingSPerS: number | null = null): LiveGapTrendNeighbour =>
  ({ carId, gapS, direction, closingSPerLap, closingSPerS, pace: null });
const trend = (sides: Partial<Pick<LiveGapTrendData, "ahead" | "behind">>): LiveGapTrendData =>
  ({ version: 1, state: "live", ahead: null, behind: null, carsAhead: [], trafficAhead: [], carsCloseAhead: 0, incidents: [], riskyCars: [], riskTracked: false, playerPace: null, fastestLap: null, ...sides });
const runTimings = (
  state: PreviousValueState,
  seconds: number,
  gapTrend: LiveGapTrendData | null,
  values: Record<string, unknown>,
  simulator: LiveResolvedSemanticFrame["simulator"] = "acc",
) => {
  const source = new RaceEventFrame({ ...frame(seconds, values), simulator });
  const result = triggerTimings({ frame: source, context: { ...source.context(), gapTrend }, sessionTimeMs: seconds * 1_000 }, state);
  return result === null ? [] : "eventKey" in result ? [result] : result;
};

const resolved = (semanticId: string, current: unknown): ResolvedValue<unknown> => ({
  semanticId,
  value: current,
  unit: null,
  mappingStatus: "direct",
  state: "ok",
  confidence: 1,
  freshness: "fresh",
  confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
  provenance: {} as ResolvedValue<unknown>["provenance"],
  schemaVersion: "test",
  limitations: [],
});

const frame = (sequence: number, values: Record<string, unknown>): LiveResolvedSemanticFrame => {
  const entries: readonly [string, unknown][] = [
    ["session.session-state", 5],
    ["race.pit-status", "out"],
    ["race.on-pit-road", false],
    ["identity.player-car-index", 0],
    ["identity.player-car-class-id", "gt3"],
    ["motion.position-x", 0],
    ["motion.position-z", 0],
    ["motion.speed", 50],
    ["motion.yaw", 0],
    ["race.competitor.car-index", [1]],
    ["race.competitor.connected", [true]],
    ["race.competitor.pit-status", ["out"]],
    ["race.competitor.car-class-id", ["gt3"]],
    ["race.competitor.laps-complete", [1]],
    ["motion.competitor.position-x", [2]],
    ["motion.competitor.position-z", [2]],
    ["motion.competitor.speed", [50]],
    ["timing.lap-number", 2],
    ["timing.last-lap", 91.2],
    ["timing.current-lap-valid", true],
    ...Object.entries(values),
  ];
  return {
    simulator: "acc",
    sessionId: 1,
    streamId: "acc-timing",
    sequence,
    observedAt: { domain: "wall-clock", milliseconds: sequence * 1000 },
    ids: entries.map(([id]) => id),
    values: entries.map(([id, value]) => resolved(id, value)),
  };
};

const events = (catalog: RaceEventDetector, source: LiveResolvedSemanticFrame) => catalog.detect(source).events;
const timingValues = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  "session.session-type": "race",
  "race.competitor.car-index": [0, 7, 9],
  "race.competitor.driver-id": ["0:0", "7:0", "9:0"],
  "race.competitor.position": [2, 1, 3],
  "race.competitor.pit-status": ["out", "out", "out"],
  "race.competitor.connected": [true, true, true],
  "timing.gap-ahead-ms": 8_000,
  "timing.gap-behind-ms": 4_000,
  ...overrides,
});
const run = (
  trigger: RaceEventDetectFunction<PreviousValueState>,
  state: PreviousValueState,
  seconds: number,
  values: Record<string, unknown>,
  simulator: LiveResolvedSemanticFrame["simulator"] = "acc",
) => {
  const source = new RaceEventFrame({ ...frame(seconds, values), simulator });
  const result = trigger({ frame: source, context: source.context(), sessionTimeMs: seconds * 1_000 }, state);
  return result === null ? [] : "eventKey" in result ? [result] : result;
};

describe("ACC Race Engineer timing and opponent triggers", () => {
  test("emits one LapTimes lap-completed event with lap/time payload for valid and invalid laps", () => {
    const catalog = new RaceEventDetector();
    events(catalog, frame(0, {}));
    const emitted = events(catalog, frame(1, { "timing.lap-number": 3, "timing.last-lap": 90.5 }));
    expect(emitted.filter((event) => event.family === "LapTimes")).toEqual([
      expect.objectContaining({ eventKey: "lap-completed", payload: { lap: 2, time: 90.5 } }),
    ]);

    const invalid = new RaceEventDetector();
    events(invalid, frame(0, { "timing.current-lap-valid": false }));
    expect(events(invalid, frame(1, {
      "timing.lap-number": 3,
      "timing.last-lap": 90.5,
      "timing.current-lap-valid": true,
    })).filter((event) => event.family === "LapTimes")).toEqual([
      expect.objectContaining({ eventKey: "lap-completed", payload: { lap: 2, time: 90.5 } }),
    ]);

    const inPit = new RaceEventDetector();
    events(inPit, frame(0, {}));
    expect(events(inPit, frame(1, {
      "timing.lap-number": 3,
      "race.pit-status": "in_pit",
    })).filter((event) => event.family === "LapTimes")).toHaveLength(0);
  });

  test("marks valid laps quicker than the best or the previous lap", () => {
    const catalog = new RaceEventDetector();
    const lapPayload = (sequence: number, lap: number, time: number, valid = true) =>
      events(catalog, frame(sequence, { "timing.lap-number": lap, "timing.last-lap": time, "timing.current-lap-valid": valid }))
        .filter((event) => event.family === "LapTimes").map((event) => event.payload);
    lapPayload(0, 1, 0);
    expect(lapPayload(1, 2, 90)).toEqual([{ lap: 1, time: 90 }]);
    expect(lapPayload(2, 3, 89, false)).toEqual([{ lap: 2, time: 89, improvement: "personal-best" }]);
    expect(lapPayload(3, 4, 85)).toEqual([{ lap: 3, time: 85 }]);
    expect(lapPayload(4, 5, 95)).toEqual([{ lap: 4, time: 95 }]);
    expect(lapPayload(5, 6, 92)).toEqual([{ lap: 5, time: 92, improvement: "faster" }]);
    expect(lapPayload(6, 7, 88)).toEqual([{ lap: 6, time: 88, improvement: "personal-best" }]);
  });

  test("calls mid-lap pace every lap against the last lap's halfway split", () => {
    const catalog = new RaceEventDetector();
    let sequence = 0;
    let lastLap = 0;
    const paceUpdates = (values: Record<string, unknown>) =>
      events(catalog, { ...frame(sequence++, { "timing.last-lap": lastLap, "timing.current-lap-valid": true, ...values }), simulator: "ac-evo" })
        .filter((event) => event.eventKey === "pace-update").map((event) => event.payload);
    const drive = (lap: number, midLapTime: number, lapTime: number) => {
      const updates = [
        ...paceUpdates({ "timing.lap-number": lap, "timing.lap-fraction": 0.1, "timing.current-lap": 5 }),
        ...paceUpdates({ "timing.lap-number": lap, "timing.lap-fraction": 0.6, "timing.current-lap": midLapTime }),
      ];
      lastLap = lapTime;
      return updates;
    };
    paceUpdates({ "timing.lap-number": 1, "timing.lap-fraction": 0, "timing.current-lap": 0 });
    expect(drive(1, 45, 90)).toEqual([]);
    expect(drive(2, 45.3, 90.6)).toEqual([{ lap: 2, deltaMs: 300 }]);
    expect(drive(3, 45, 90)).toEqual([{ lap: 3, deltaMs: -300 }]);
    expect(drive(4, 45, 90)).toEqual([]);
    expect(drive(5, 46, 92)).toEqual([{ lap: 5, deltaMs: 1000 }]);
    expect(drive(6, 45.2, 90.4)).toEqual([{ lap: 6, deltaMs: -800 }]);
  });

  test("waiting in the garage before a race does not cost lap two its mid-lap pace call", () => {
    const catalog = new RaceEventDetector();
    let sequence = 0;
    const paceUpdates = (lap: number, fraction: number, elapsed: number, pit = "out") =>
      events(catalog, { ...frame(sequence++, { "timing.lap-number": lap, "timing.lap-fraction": fraction, "timing.current-lap": elapsed, "race.pit-status": pit }), simulator: "ac-evo" })
        .filter((event) => event.eventKey === "pace-update").map((event) => event.payload);
    paceUpdates(1, 0.02, 300, "in_pit");
    paceUpdates(1, 0.4, 340);
    paceUpdates(1, 0.6, 360);
    paceUpdates(1, 0.02, 1);
    paceUpdates(1, 0.4, 40);
    expect(paceUpdates(1, 0.6, 70.9)).toEqual([]);
    paceUpdates(1, 0.99, 140);
    paceUpdates(1, 0.001, 0.1);
    paceUpdates(2, 0.002, 0.2);
    paceUpdates(2, 0.4, 40);
    expect(paceUpdates(2, 0.6, 71.2)).toEqual([{ lap: 2, deltaMs: 300 }]);
  });

  test("emits one opponent lap-completed event per competitor increment, not fresh-array churn", () => {
    const catalog = new RaceEventDetector();
    events(catalog, frame(0, { "race.competitor.laps-complete": [1] }));
    const increment = events(catalog, frame(1, { "race.competitor.laps-complete": [2] }));
    expect(increment.filter((event) => event.family === "Opponents")).toEqual([
      expect.objectContaining({ eventKey: "opponent-lap-completed", payload: { competitorIndex: 1, lap: 2 } }),
    ]);
    expect(events(catalog, frame(2, { "race.competitor.laps-complete": [2] })).filter((event) => event.family === "Opponents")).toHaveLength(0);
    expect(events(catalog, frame(3, { "race.competitor.laps-complete": [2] })).filter((event) => event.family === "Opponents")).toHaveLength(0);
  });

  test("calls a different-class car once when it closes inside the window, from any direction and at any speed", () => {
    const catalog = new RaceEventDetector();
    const multiclass = (sequence: number, x: number, z: number) => events(catalog, frame(sequence, {
      "race.competitor.car-class-id": ["gt4"],
      "motion.competitor.position-x": [x],
      "motion.competitor.position-z": [z],
      "motion.competitor.speed": [10],
    })).filter((event) => event.family === "MulticlassWarnings");
    expect(multiclass(0, 0, -30)).toHaveLength(0);
    expect(multiclass(1, 0, -20)).toEqual([
      expect.objectContaining({ eventKey: "multiclass-traffic", payload: { competitorIndex: 1 } }),
    ]);
    expect(multiclass(2, 0, -10)).toHaveLength(0);
    expect(multiclass(3, 0, -15)).toHaveLength(0);
    expect(multiclass(4, 0, -40)).toHaveLength(0);
    expect(multiclass(100, 0, 24)).toHaveLength(1);
  });

  test("ignores multiclass cars that are opening, same class, or in the pits", () => {
    const catalog = new RaceEventDetector();
    const multiclass = (sequence: number, z: number, extra: Record<string, unknown> = {}) => events(catalog, frame(sequence, {
      "race.competitor.car-class-id": ["gt4"],
      "motion.competitor.position-x": [0],
      "motion.competitor.position-z": [z],
      ...extra,
    })).filter((event) => event.family === "MulticlassWarnings");
    expect(multiclass(0, 5)).toHaveLength(0);
    expect(multiclass(1, 10)).toHaveLength(0);
    expect(multiclass(2, 8, { "race.competitor.car-class-id": ["gt3"] })).toHaveLength(0);
    expect(multiclass(3, 9)).toHaveLength(0);
    expect(multiclass(4, 7, { "race.competitor.pit-status": ["in_pit"] })).toHaveLength(0);
    expect(multiclass(5, 8)).toHaveLength(0);
    expect(multiclass(6, 6)).toHaveLength(1);
  });

  test("keeps unconfigured or source-incomplete families silent", () => {
    const catalog = new RaceEventDetector();
    events(catalog, frame(0, {}));
    const emitted = events(catalog, frame(1, {
      "timing.lap-fraction": 0.5,
      "race.competitor.laps-complete": [3],
      "race.competitor.rating": [99],
      "session.driver-change.drivers-used": ["driver-b"],
    }));
    expect(emitted.filter((event) => ["Timings", "WatchedOpponents", "Ratings", "DriverSwaps"].includes(event.family))).toHaveLength(0);
  });
});

describe("source-backed timing and driver changes", () => {
  test("announces closing and growing from tracker values for the ACC neighbours, then holds the reversal and follow-up timers", () => {
    const state = createPreviousValueState();
    const consume = (seconds: number, gapTrend: LiveGapTrendData | null) =>
      runTimings(state, seconds, gapTrend, timingValues());
    expect(consume(0, trend({ ahead: neighbour("7", 4.5, "closing", 0.5) }))).toEqual([expect.objectContaining({
      eventKey: "gap-ahead-closing",
      subjectId: "ahead:7",
      payload: { competitorIndex: 7, gapSeconds: 4.5, closingSPerLap: 0.5, closingSPerS: null, riskReason: null, riskLevel: null },
    })]);
    expect(consume(10, trend({ ahead: neighbour("7", 4, "closing", 0.6) }))).toEqual([]);
    expect(consume(14, trend({ ahead: neighbour("7", 4, "opening", -0.4) }))).toEqual([]);
    expect(consume(20, trend({ ahead: neighbour("7", 4, "opening", -0.4) })).map(event => event.eventKey)).toEqual(["gap-ahead-reversed-growing"]);
    expect(consume(31, trend({ ahead: neighbour("7", 4, "opening", -0.4), behind: neighbour("9", 3, "closing", 1.2) })).map(event => event.eventKey))
      .toEqual(["gap-behind-closing"]);
    expect(consume(40, trend({ ahead: neighbour("7", 4, "opening", -0.4) }))).toEqual([]);
  });

  test("stays silent under the 0.3 s/lap threshold, beyond 600 s, without a reference lap, or with no tracker", () => {
    const state = createPreviousValueState();
    expect(runTimings(state, 0, trend({ ahead: neighbour("7", 4, "closing", 0.29) }), timingValues())).toEqual([]);
    expect(runTimings(state, 10, trend({ ahead: neighbour("7", 601, "closing", 2) }), timingValues())).toEqual([]);
    expect(runTimings(state, 20, trend({ ahead: neighbour("7", 4, "closing", null) }), timingValues())).toEqual([]);
    expect(runTimings(state, 30, null, timingValues())).toEqual([]);
    expect(runTimings(state, 40, trend({ ahead: neighbour("7", 4, "closing", 0.3) }), timingValues()).map(event => event.eventKey)).toEqual(["gap-ahead-closing"]);
  });

  test("a lapse below threshold keeps the car context so the same trend is a follow-up; a replacement neighbour announces afresh", () => {
    const state = createPreviousValueState();
    const closing = (car: string, gap = 3) => trend({ ahead: neighbour(car, gap, "closing", 0.5) });
    expect(runTimings(state, 0, closing("7"), timingValues())).toHaveLength(1);
    expect(runTimings(state, 10, trend({ ahead: neighbour("7", 3, "stable", 0.1) }), timingValues())).toEqual([]);
    expect(runTimings(state, 15, closing("7"), timingValues())).toEqual([]);
    expect(runTimings(state, 31, closing("7"), timingValues())).toEqual([]);
    expect(runTimings(state, 46, closing("7", 2.5), timingValues()).map(event => event.eventKey)).toEqual(["gap-ahead-still-closing"]);
    expect(runTimings(state, 47, closing("8"), timingValues()).map(event => [event.eventKey, event.subjectId])).toEqual([["gap-ahead-closing", "ahead:8"]]);
  });

  test("never announces under caution, in the pits or when spectating; AC Evo also works outside a race", () => {
    const closing = trend({ ahead: neighbour("7", 3, "closing", 0.5) });
    const green: Record<string, { simulator: LiveResolvedSemanticFrame["simulator"]; values: Record<string, unknown>; broken: Record<string, unknown>[] }> = {
      acc: { simulator: "acc", values: {}, broken: [{ "race.flag-status": "yellow" }, { "race.pit-status": "in_pit" }, { "session.session-state": 3 }, { "session.session-type": "qualifying" }, { "session.is-spectating": true }] },
      "ac-evo": { simulator: "ac-evo", values: { "race.flag-status": "none" }, broken: [{ "race.flag-status": "yellow" }, { "race.pit-status": "in_pit" }, { "race.flag-status": undefined }] },
      "f1-2025": { simulator: "f1-2025", values: { "race.safety-car-status": 0, "race.flag-status": "none" }, broken: [{ "race.safety-car-status": 3 }, { "race.safety-car-status": 1 }, { "race.flag-status": "yellow" }, { "race.pit-status": "in_pit" }, { "session.session-type": "qualifying" }] },
      iracing: { simulator: "iracing", values: { "session.session-state": 4, "session.session-flags": 0x4, "race.on-pit-road": false }, broken: [{ "session.session-state": 3 }, { "session.session-flags": 0x4 | 0x10 }, { "session.session-flags": 0x4 | 0x4000 }, { "race.on-pit-road": true }, { "session.session-type": "practice" }] },
    };
    for (const [game, { simulator, values, broken }] of Object.entries(green)) {
      expect(runTimings(createPreviousValueState(), 0, closing, timingValues(values), simulator).map(event => event.eventKey), game).toEqual(["gap-ahead-closing"]);
      for (const [index, override] of broken.entries()) {
        expect(runTimings(createPreviousValueState(), 0, closing, timingValues({ ...values, ...override }), simulator), `${game} #${index}`).toEqual([]);
      }
    }
    expect(runTimings(createPreviousValueState(), 0, closing, timingValues({ ...green["ac-evo"]!.values, "session.session-type": "practice" }), "ac-evo").map(event => event.eventKey)).toEqual(["gap-ahead-closing"]);
  });

  test("AC Evo has no neighbour identity: subject is the side and competitorIndex is null", () => {
    const events = runTimings(createPreviousValueState(), 0, trend({ behind: neighbour(null, 2, "closing", 0.8) }), timingValues({ "race.flag-status": "none" }), "ac-evo");
    expect(events).toEqual([expect.objectContaining({ eventKey: "gap-behind-closing", subjectId: "behind:unknown", payload: { competitorIndex: null, gapSeconds: 2, closingSPerLap: 0.8, closingSPerS: null, riskReason: null, riskLevel: null } })]);
  });

  test("gap callout carries the risk reason of a risky neighbour", () => {
    const riskyCars = [{ carId: "7", level: "high" as const, incidentCount: 2, trackCutCount: 3, driverName: null, carNumber: null }];
    const events = runTimings(createPreviousValueState(), 0, { ...trend({ ahead: neighbour("7", 3, "closing", 0.5), behind: neighbour("9", 2, "closing", 0.8) }), riskyCars }, timingValues({ "race.flag-status": "none" }), "ac-evo");
    expect(events.map((event) => [event.eventKey, event.payload.riskReason ?? null, event.payload.riskLevel ?? null])).toEqual([["gap-ahead-closing", "both", "high"], ["gap-behind-closing", null, null], ["risky-driver-ahead", null, null]]);
  });

  test("gap callout omits risk context beyond five seconds", () => {
    const riskyCars = [{ carId: "7", level: "high" as const, incidentCount: 2, trackCutCount: 3, driverName: null, carNumber: null }];
    const atFive = runTimings(createPreviousValueState(), 0, { ...trend({ ahead: neighbour("7", 5, "closing", 0.5) }), riskyCars }, timingValues({ "race.flag-status": "none" }), "ac-evo");
    expect(atFive.map((event) => [event.eventKey, event.payload.riskReason ?? null, event.payload.riskLevel ?? null])).toEqual([["gap-ahead-closing", "both", "high"]]);
    const overFive = runTimings(createPreviousValueState(), 0, { ...trend({ ahead: neighbour("7", 5.01, "closing", 0.5) }), riskyCars, riskTracked: true }, timingValues({ "race.flag-status": "none" }), "ac-evo");
    expect(overFive.map((event) => [event.eventKey, event.payload.riskReason ?? null, event.payload.riskLevel ?? null])).toEqual([["gap-ahead-closing", null, null]]);
  });

  test("gap callout ignores a low-risk neighbour", () => {
    const riskyCars = [{ carId: "7", level: "low" as const, incidentCount: 1, trackCutCount: 0, driverName: null, carNumber: null }];
    const events = runTimings(createPreviousValueState(), 0, { ...trend({ ahead: neighbour("7", 3, "closing", 0.5) }), riskyCars }, timingValues({ "race.flag-status": "none" }), "ac-evo");
    expect(events.map((event) => [event.payload.riskReason, event.payload.riskLevel])).toEqual([[null, null]]);
  });

  describe("trend from seconds-per-second on lap one", () => {
    test("classifies by closingSPerS without a reference lap", () => {
      const state = createPreviousValueState();
      const events = runTimings(state, 0, trend({ behind: neighbour("5", 2, "closing", null, 0.15) }), timingValues());
      expect(events).toEqual([expect.objectContaining({ eventKey: "gap-behind-closing", payload: { competitorIndex: 5, gapSeconds: 2, closingSPerLap: null, closingSPerS: 0.15, riskReason: null, riskLevel: null } })]);
      expect(runTimings(createPreviousValueState(), 0, trend({ ahead: neighbour("5", 2, "opening", null, -0.15) }), timingValues()).map(event => event.eventKey)).toEqual(["gap-ahead-growing"]);
    });

    test("below 0.02 s/s stays silent even when a per-lap rate is present, while a realistic 0.05 s/s fires", () => {
      expect(runTimings(createPreviousValueState(), 0, trend({ ahead: neighbour("5", 2, "stable", null, 0.019) }), timingValues())).toEqual([]);
      expect(runTimings(createPreviousValueState(), 0, trend({ ahead: neighbour("5", 2, "stable", 0.5, 0.004) }), timingValues())).toEqual([]);
      expect(runTimings(createPreviousValueState(), 0, trend({ ahead: neighbour("5", 2, "closing", null, 0.05) }), timingValues()).map(event => event.eventKey)).toEqual(["gap-ahead-closing"]);
      expect(runTimings(createPreviousValueState(), 0, trend({ ahead: neighbour("5", 2, "closing", 0.5, null) }), timingValues()).map(event => event.eventKey)).toEqual(["gap-ahead-closing"]);
    });

    test("closingSPerS wins over a contradicting per-lap value", () => {
      expect(runTimings(createPreviousValueState(), 0, trend({ ahead: neighbour("5", 2, "closing", -0.5, 0.15) }), timingValues()).map(event => event.eventKey)).toEqual(["gap-ahead-closing"]);
      expect(runTimings(createPreviousValueState(), 0, trend({ ahead: neighbour("5", 2, "opening", 0.5, -0.15) }), timingValues()).map(event => event.eventKey)).toEqual(["gap-ahead-growing"]);
    });
    test("a behind gap holding near four seconds stays silent despite a small rate", () => {
      expect(runTimings(createPreviousValueState(), 0, trend({ behind: neighbour("5", 4, "closing", 0.7, 0.005) }), timingValues())).toEqual([]);
    });

  });

  describe("conversation context per neighbour", () => {
    const keys = (state: PreviousValueState, seconds: number, sides: Parameters<typeof trend>[0]) =>
      runTimings(state, seconds, trend(sides), timingValues()).map(event => event.eventKey);
    const closingAhead = (car = "7", gap = 3) => ({ ahead: neighbour(car, gap, "closing", 0.5) });
    const growingAhead = (car = "7") => ({ ahead: neighbour(car, 3, "opening", -0.5) });

    test("same trend holding 45 s after the last call becomes a follow-up, not before", () => {
      const state = createPreviousValueState();
      expect(keys(state, 0, closingAhead())).toEqual(["gap-ahead-closing"]);
      expect(keys(state, 44, closingAhead("7", 2.5))).toEqual([]);
      expect(keys(state, 45, closingAhead("7", 2.5))).toEqual(["gap-ahead-still-closing"]);
      expect(keys(state, 89, closingAhead("7", 2))).toEqual([]);
      expect(keys(state, 90, closingAhead("7", 2))).toEqual(["gap-ahead-still-closing"]);
    });

    test("a follow-up stays silent when the gap has not moved in the announced direction", () => {
      const state = createPreviousValueState();
      expect(keys(state, 0, closingAhead())).toEqual(["gap-ahead-closing"]);
      expect(keys(state, 45, closingAhead("7", 3.5))).toEqual([]);
      expect(keys(state, 90, closingAhead("7", 4.5))).toEqual([]);
    });

    test("a follow-up ignores gap movement smaller than 0.25 s", () => {
      const state = createPreviousValueState();
      expect(keys(state, 0, closingAhead())).toEqual(["gap-ahead-closing"]);
      expect(keys(state, 45, closingAhead("7", 2.9))).toEqual([]);
      expect(keys(state, 46, closingAhead("7", 2.75))).toEqual(["gap-ahead-still-closing"]);
    });

    test("follow-ups exist for every side and trend", () => {
      const cases = [
        ["ahead", "closing", 0.5], ["ahead", "growing", -0.5], ["behind", "closing", 0.5], ["behind", "growing", -0.5],
      ] as const;
      for (const [side, name, closing] of cases) {
        const state = createPreviousValueState();
        const sides = (gap: number) => ({ [side]: neighbour("7", gap, name === "closing" ? "closing" : "opening", closing) }) as Parameters<typeof trend>[0];
        expect(keys(state, 0, sides(3))).toEqual([`gap-${side}-${name}`]);
        expect(keys(state, 45, sides(name === "closing" ? 2.5 : 3.5))).toEqual([`gap-${side}-still-${name}`]);
      }
    });

    test("a reversal on the same car fires after 15 s, in both directions and on both sides", () => {
      const cases = [
        ["ahead", "closing", "growing"], ["ahead", "growing", "closing"], ["behind", "closing", "growing"], ["behind", "growing", "closing"],
      ] as const;
      for (const [side, first, second] of cases) {
        const state = createPreviousValueState();
        const build = (name: string) => ({ [side]: neighbour("7", 3, name === "closing" ? "closing" : "opening", name === "closing" ? 0.5 : -0.5) }) as Parameters<typeof trend>[0];
        expect(keys(state, 0, build(first))).toEqual([`gap-${side}-${first}`]);
        expect(keys(state, 14, build(second))).toEqual([]);
        expect(keys(state, 15, build(second))).toEqual([`gap-${side}-reversed-${second}`]);
        expect(keys(state, 20, build(first))).toEqual([]);
        expect(keys(state, 30, build(first))).toEqual([`gap-${side}-reversed-${first}`]);
      }
    });

    test("a stable lapse keeps context: opposite trend later is a reversal", () => {
      const state = createPreviousValueState();
      expect(keys(state, 0, closingAhead())).toEqual(["gap-ahead-closing"]);
      expect(keys(state, 10, { ahead: neighbour("7", 3, "stable", 0.1) })).toEqual([]);
      expect(keys(state, 20, growingAhead())).toEqual(["gap-ahead-reversed-growing"]);
    });

    test("a different car or a neighbour that left resets the context", () => {
      const state = createPreviousValueState();
      expect(keys(state, 0, closingAhead("7"))).toEqual(["gap-ahead-closing"]);
      expect(keys(state, 50, closingAhead("8"))).toEqual(["gap-ahead-closing"]);
      expect(keys(state, 51, {})).toEqual([]);
      expect(keys(state, 120, closingAhead("8"))).toEqual(["gap-ahead-closing"]);
    });

    test("unidentified neighbour keeps context while present", () => {
      const state = createPreviousValueState();
      const unknown = { behind: neighbour(null, 2, "closing", 0.8) };
      expect(keys(state, 0, unknown)).toEqual(["gap-behind-closing"]);
      expect(runTimings(state, 45, trend({ behind: neighbour(null, 1.5, "closing", 0.8) }), timingValues()).map(event => event.subjectId)).toEqual(["behind:unknown"]);
    });

    test("a neighbour that briefly drops out or crosses the 600 s ceiling is not announced again", () => {
      const state = createPreviousValueState();
      const growing = (gapS: number) => ({ ahead: neighbour(null, gapS, "opening", -0.5) });
      expect(keys(state, 0, growing(3))).toEqual(["gap-ahead-growing"]);
      expect(keys(state, 5, {})).toEqual([]);
      expect(keys(state, 10, growing(3.5))).toEqual([]);
      expect(keys(state, 20, growing(601))).toEqual([]);
      expect(keys(state, 30, growing(4.5))).toEqual([]);
      expect(keys(state, 45, growing(4.8))).toEqual(["gap-ahead-still-growing"]);
    });

    test("a car ahead within a second is not announced, one behind still is", () => {
      const state = createPreviousValueState();
      expect(keys(state, 0, { ahead: neighbour("7", 0.9, "closing", 0.8), behind: neighbour("8", 0.9, "closing", 0.8) })).toEqual(["gap-behind-closing"]);
      expect(keys(state, 1, { ahead: neighbour("7", 1, "opening", -0.8) })).toEqual(["gap-ahead-growing"]);
    });

    test("follow-ups still respect the 600 s announcement ceiling", () => {
      const state = createPreviousValueState();
      expect(keys(state, 0, closingAhead())).toEqual(["gap-ahead-closing"]);
      expect(keys(state, 45, { ahead: neighbour("7", 601, "closing", 0.5) })).toEqual([]);
    });
  });

  describe("battle ahead", () => {
    const ahead = (...gaps: number[]) => gaps.map((gapS, index) => ({ carId: String(index + 1), gapS }));
    const battleKeys = (state: PreviousValueState, seconds: number, ...gaps: number[]) =>
      runTimings(state, seconds, { ...trend({}), carsAhead: ahead(...gaps) }, timingValues()).filter(event => event.eventKey === "battle-ahead");

    test("fires once the pair has been within 1 s of each other for 5 s", () => {
      const state = createPreviousValueState();
      expect(battleKeys(state, 0, 8, 8.8)).toEqual([]);
      expect(battleKeys(state, 4, 8, 8.8)).toEqual([]);
      expect(battleKeys(state, 5, 8.1, 8.9)).toEqual([expect.objectContaining({ eventKey: "battle-ahead", payload: { carCount: 2, gapSeconds: 8.1 } })]);
    });

    test("reports three cars when the third is within 1 s of the second", () => {
      const state = createPreviousValueState();
      battleKeys(state, 0, 8, 8.5, 9.4);
      expect(battleKeys(state, 5, 8, 8.5, 9.4)).toEqual([expect.objectContaining({ payload: { carCount: 3, gapSeconds: 8 } })]);
      const other = createPreviousValueState();
      battleKeys(other, 0, 8, 8.5, 9.6);
      expect(battleKeys(other, 5, 8, 8.5, 9.6)).toEqual([expect.objectContaining({ payload: { carCount: 2, gapSeconds: 8 } })]);
    });

    test("does not fire for a spread above 1 s, a nearest gap under 3 s, or fewer than two cars", () => {
      const state = createPreviousValueState();
      for (const [gaps] of [[[12, 13.2]], [[2.9, 3.2]], [[12]], [[]]] as const) {
        battleKeys(state, 0, ...gaps);
        expect(battleKeys(state, 30, ...gaps)).toEqual([]);
      }
    });

    test("stays silent while the player car is stationary on the grid, then needs 5 s moving", () => {
      const state = createPreviousValueState();
      const run = (seconds: number, speed: number) =>
        runTimings(state, seconds, { ...trend({}), carsAhead: ahead(12, 12.5) }, timingValues({ "motion.speed": speed })).filter(event => event.eventKey === "battle-ahead");
      for (let t = 0; t <= 30; t += 1) expect(run(t, 0)).toEqual([]);
      expect(run(31, 50)).toEqual([]);
      expect(run(35, 50)).toEqual([]);
      expect(run(36, 50)).toHaveLength(1);
    });

    test("a brief gate closure after announcing does not bypass the 90 s cooldown", () => {
      const state = createPreviousValueState();
      const run = (seconds: number, speed: number) =>
        runTimings(state, seconds, { ...trend({}), carsAhead: ahead(12, 12.5) }, timingValues({ "motion.speed": speed })).filter(event => event.eventKey === "battle-ahead");
      run(0, 50);
      expect(run(5, 50)).toHaveLength(1);
      for (const pause of [20, 40]) {
        expect(run(pause, 0)).toEqual([]);
        for (let t = pause + 1; t <= pause + 15; t += 1) expect(run(t, 50)).toEqual([]);
      }
      expect(run(95, 50)).toEqual([]);
    });

    test("interrupting the pairing restarts the 5 s sustain", () => {
      const state = createPreviousValueState();
      battleKeys(state, 0, 12, 12.5);
      battleKeys(state, 3, 12, 13.5);
      expect(battleKeys(state, 6, 12, 12.5)).toEqual([]);
      expect(battleKeys(state, 11, 12, 12.5)).toHaveLength(1);
    });

    test("stays quiet for the same battle, re-arms only after 20 s dissolved, and honours the 90 s cooldown", () => {
      const state = createPreviousValueState();
      battleKeys(state, 0, 12, 12.5);
      expect(battleKeys(state, 5, 12, 12.5)).toHaveLength(1);
      for (let t = 6; t <= 200; t += 1) expect(battleKeys(state, t, 12, 12.5)).toEqual([]);
      battleKeys(state, 201, 12, 14);
      expect(battleKeys(state, 220, 12, 14)).toEqual([]);
      battleKeys(state, 221, 12, 14);
      battleKeys(state, 222, 12, 12.5);
      expect(battleKeys(state, 226, 12, 12.5)).toEqual([]);
      expect(battleKeys(state, 227, 12, 12.5)).toHaveLength(1);
    });

    test("cooldown blocks a re-armed battle inside 90 s", () => {
      const state = createPreviousValueState();
      battleKeys(state, 0, 12, 12.5);
      expect(battleKeys(state, 5, 12, 12.5)).toHaveLength(1);
      battleKeys(state, 6, 12, 14);
      battleKeys(state, 27, 12, 14);
      battleKeys(state, 28, 12, 12.5);
      expect(battleKeys(state, 40, 12, 12.5)).toEqual([]);
      expect(battleKeys(state, 94, 12, 12.5)).toEqual([]);
      expect(battleKeys(state, 95, 12, 12.5)).toHaveLength(1);
    });

    test("is gated like the other timing events", () => {
      const state = createPreviousValueState();
      const cars = { ...trend({}), carsAhead: ahead(12, 12.5) };
      runTimings(state, 0, cars, timingValues({ "session.session-type": "practice" }));
      expect(runTimings(state, 10, cars, timingValues({ "session.session-type": "practice" }))).toEqual([]);
    });
  });

  describe("traffic hazards ahead", () => {
    const hazard = (carId: string | null, distanceM: number, kind: "stopped" | "slow") => ({ carId, distanceM, speedMps: kind === "stopped" ? 0 : 20, kind, side: null, blocking: null, coverage: null, clearSide: null });
    const hazards = (state: PreviousValueState, seconds: number, trafficAhead: ReturnType<typeof hazard>[], values: Record<string, unknown> = {}) =>
      runTimings(state, seconds, { ...trend({}), trafficAhead }, timingValues({ "session.session-type": "practice", "race.flag-status": "none", ...values }), "ac-evo")
        .filter(event => event.eventKey.startsWith("hazard-"));

    test("a stopped car within 8 seconds is a warning in any session type, with the nearest car as subject", () => {
      expect(hazards(createPreviousValueState(), 0, [hazard("7", 180, "stopped")])).toEqual([
        expect.objectContaining({ eventKey: "hazard-stopped-ahead", subjectId: "hazard:7", payload: { carCount: 1, distanceM: 180 } }),
      ]);
    });

    test("several stopped cars report the count; a car beyond 8 seconds is ignored", () => {
      expect(hazards(createPreviousValueState(), 0, [hazard("7", 180, "stopped"), hazard("8", 220, "stopped")])[0]?.payload).toEqual({ carCount: 2, distanceM: 180 });
      expect(hazards(createPreviousValueState(), 0, [hazard("7", 401, "stopped")])).toEqual([]);
    });

    test("a slow car within 8 seconds fires; farther does not; a stopped car takes precedence", () => {
      expect(hazards(createPreviousValueState(), 0, [hazard("7", 200, "slow")]).map(event => event.eventKey)).toEqual(["hazard-slow-ahead"]);
      expect(hazards(createPreviousValueState(), 0, [hazard("7", 250, "slow")])).toEqual([]);
      expect(hazards(createPreviousValueState(), 0, [hazard("7", 100, "slow"), hazard("8", 300, "stopped")]).map(event => event.eventKey)).toEqual(["hazard-stopped-ahead"]);
    });

    test("per-car 30 s cooldown; a different car is announced at once", () => {
      const state = createPreviousValueState();
      expect(hazards(state, 0, [hazard("7", 200, "stopped")])).toHaveLength(1);
      expect(hazards(state, 29, [hazard("7", 100, "stopped")])).toEqual([]);
      expect(hazards(state, 30, [hazard("7", 100, "stopped")])).toHaveLength(1);
      expect(hazards(state, 31, [hazard("9", 100, "stopped")])).toHaveLength(1);
    });

    test("a slow car that stops is called again after 5 s; the reverse does not", () => {
      const state = createPreviousValueState();
      expect(hazards(state, 0, [hazard("7", 200, "slow")]).map(event => event.eventKey)).toEqual(["hazard-slow-ahead"]);
      expect(hazards(state, 5, [hazard("7", 150, "stopped")]).map(event => event.eventKey)).toEqual(["hazard-stopped-ahead"]);
      expect(hazards(state, 7, [hazard("7", 100, "slow")])).toEqual([]);
    });

    test("different slow cars in quick succession get one call; a stopped car still gets through", () => {
      const state = createPreviousValueState();
      expect(hazards(state, 0, [hazard("7", 200, "slow")]).map(event => event.eventKey)).toEqual(["hazard-slow-ahead"]);
      expect(hazards(state, 4, [hazard("8", 200, "slow")])).toEqual([]);
      expect(hazards(state, 8, [hazard("9", 200, "slow")])).toEqual([]);
      expect(hazards(state, 9, [hazard("10", 200, "stopped")]).map(event => event.eventKey)).toEqual(["hazard-stopped-ahead"]);
      expect(hazards(state, 31, [hazard("11", 200, "slow")]).map(event => event.eventKey)).toEqual(["hazard-slow-ahead"]);
    });

    test("stays silent below 20 m/s, with no hazard, in the pits or while spectating", () => {
      expect(hazards(createPreviousValueState(), 0, [hazard("7", 100, "stopped")], { "motion.speed": 19 })).toEqual([]);
      expect(hazards(createPreviousValueState(), 0, [])).toEqual([]);
      expect(hazards(createPreviousValueState(), 0, [hazard("7", 100, "stopped")], { "race.pit-status": "in_pit" })).toEqual([]);
      expect(hazards(createPreviousValueState(), 0, [hazard("7", 100, "stopped")], { "session.is-spectating": true })).toEqual([]);
    });

    test("hazards do not disturb race gap events in the same frame", () => {
      const events = runTimings(createPreviousValueState(), 0, { ...trend({ ahead: neighbour("7", 3, "closing", 0.5) }), trafficAhead: [hazard("9", 100, "stopped")] }, timingValues({ "race.flag-status": "none" }), "ac-evo");
      expect(events.map(event => event.eventKey)).toEqual(["gap-ahead-closing", "hazard-stopped-ahead"]);
    });
  });

  describe("track incidents", () => {
    const incident = (id: string, kind: "crash" | "pileup", startedAtMs: number, carCount = kind === "crash" ? 1 : 4, cornerLabel: string | null = "Turn 3", lapFraction: number | null = null, distanceM: number | null = 100): LiveTrackIncident =>
      ({ id, kind, carCount, cornerLabel, afterCorner: false, lapFraction, distanceM, startedAtMs, onTrack: null, side: null, coverage: null, clearSide: null });
    const incidents = (state: PreviousValueState, seconds: number, list: ReturnType<typeof incident>[], values: Record<string, unknown> = {}) =>
      runTimings(state, seconds, { ...trend({}), incidents: list }, timingValues({ "session.session-type": "practice", "race.flag-status": "none", ...values }), "ac-evo")
        .filter(event => event.eventKey.startsWith("incident-"));

    test("a lone crash waits a second, then is announced once with the corner and its own subject", () => {
      const state = createPreviousValueState();
      expect(incidents(state, 100, [incident("a", "crash", 99_100)])).toEqual([]);
      expect(incidents(state, 101, [incident("a", "crash", 99_100)])).toEqual([
        expect.objectContaining({ eventKey: "incident-crash", subjectId: "incident:a", payload: { carCount: 1, corner: "Turn 3", afterCorner: false, ahead: true } }),
      ]);
      expect(incidents(state, 120, [incident("a", "crash", 99_100)])).toEqual([]);
    });

    test("a clump that forms while the crash settles is called once as a group", () => {
      const state = createPreviousValueState();
      expect(incidents(state, 100, [incident("a", "crash", 99_100)])).toEqual([]);
      expect(incidents(state, 101, [incident("a", "pileup", 99_100, 3)])).toEqual([
        expect.objectContaining({ eventKey: "incident-pileup", payload: { carCount: 3, corner: "Turn 3", afterCorner: false, ahead: true } }),
      ]);
      expect(incidents(state, 110, [incident("a", "pileup", 99_000, 4)])).toEqual([]);
    });

    test("a known incident gap is forwarded instead of the incident side", () => {
      const sided: LiveTrackIncident = { ...incident("s", "pileup", 99_000, 3), onTrack: true, side: "left", clearSide: "right" };
      expect(incidents(createPreviousValueState(), 101, [sided])).toEqual([
        expect.objectContaining({
          eventKey: "incident-pileup",
          payload: { carCount: 3, corner: "Turn 3", afterCorner: false, ahead: true, onTrack: true, clearSide: "right" },
        }),
      ]);
    });

    test("incidents without a known corner are still called, with a null corner", () => {
      const state = createPreviousValueState();
      expect(incidents(state, 101, [incident("a", "crash", 98_000, 1, null)])).toEqual([
        expect.objectContaining({ eventKey: "incident-crash", payload: { carCount: 1, corner: null, afterCorner: false, ahead: true } }),
      ]);
      expect(incidents(createPreviousValueState(), 101, [incident("b", "pileup", 99_000, 3, null)])).toEqual([
        expect.objectContaining({ eventKey: "incident-pileup", payload: { carCount: 3, corner: null, afterCorner: false, ahead: true } }),
      ]);
    });

    test("an announced crash that grows into a group is called once more as the group", () => {
      const state = createPreviousValueState();
      expect(incidents(state, 103, [incident("a", "crash", 99_000)]).map(event => event.eventKey)).toEqual(["incident-crash"]);
      expect(incidents(state, 108, [incident("a", "pileup", 99_000)]).map(event => event.eventKey)).toEqual([]);
      expect(incidents(state, 111, [incident("a", "pileup", 99_000)]).map(event => event.eventKey)).toEqual(["incident-pileup"]);
    });

    test("incidents behind the player or beyond 500 m are not announced", () => {
      const state = createPreviousValueState();
      const behind = incident("behind", "crash", 96_000, 1, "Turn 3", null, -10);
      const far = incident("far", "pileup", 96_000, 4, "Turn 3", null, 500.01);
      const unknown = incident("unknown", "crash", 96_000, 1, "Turn 3", null, null);
      expect(incidents(state, 100, [behind, far, unknown])).toEqual([]);
      const atLimit = incident("limit", "crash", 96_000, 1, "Turn 3", null, 500);
      expect(incidents(createPreviousValueState(), 100, [atLimit])).toEqual([
        expect.objectContaining({ subjectId: "incident:limit", payload: { carCount: 1, corner: "Turn 3", afterCorner: false, ahead: true } }),
      ]);
    });

    test("the nearest incident ahead goes first", () => {
      const state = createPreviousValueState();
      const far = incident("far", "pileup", 100_000, 4, "Turn 3", null, 400);
      const near = incident("near", "crash", 96_000, 1, "Turn 1", null, 100);
      expect(incidents(state, 100, [far, near])).toEqual([
        expect.objectContaining({ subjectId: "incident:near", payload: { carCount: 1, corner: "Turn 1", afterCorner: false, ahead: true } }),
      ]);
      expect(incidents(state, 108, [far, near]).map(event => event.subjectId)).toEqual(["incident:far"]);
    });

    test("suppressed while spectating, in the pits and without incidents", () => {
      expect(incidents(createPreviousValueState(), 100, [incident("a", "crash", 96_000)], { "session.is-spectating": true })).toEqual([]);
      expect(incidents(createPreviousValueState(), 100, [incident("a", "crash", 96_000)], { "race.pit-status": "in_pit" })).toEqual([]);
      expect(incidents(createPreviousValueState(), 100, [])).toEqual([]);
    });
  });

  test("a timeline rewind drops the cooldown baseline", () => {
    const state = createPreviousValueState();
    expect(runTimings(state, 100, trend({ ahead: neighbour("7", 3, "closing", 0.5) }), timingValues())).toHaveLength(1);
    expect(runTimings(state, 10, trend({ ahead: neighbour("7", 3, "closing", 0.5) }), timingValues())).toHaveLength(1);
  });

  test("reports actual same-car driver replacement, not reorder or newly joined cars", () => {
    const state = createPreviousValueState();
    const consume = (seconds: number, overrides: Record<string, unknown> = {}) =>
      run(triggerDriverSwaps, state, seconds, timingValues(overrides));
    expect(consume(0)).toEqual([]);
    expect(consume(1, {
      "race.competitor.car-index": [9, 0, 7],
      "race.competitor.driver-id": ["9:0", "0:0", "7:0"],
    })).toEqual([]);
    const swapped = { "race.competitor.driver-id": ["0:0", "7:1", "9:0"] };
    expect(consume(2, swapped)).toEqual([expect.objectContaining({
      eventKey: "driver-changed", subjectId: "7",
      payload: { competitorIndex: 7, previousDriverId: "7:0", driverId: "7:1" },
    })]);
    expect(consume(3, swapped)).toEqual([]);
    expect(consume(4, {
      "race.competitor.car-index": [0, 8, 9],
      "race.competitor.driver-id": ["0:0", "8:0", "9:0"],
    })).toEqual([]);
    expect(consume(5, swapped)).toEqual([]);
  });

  test("driver swaps never bridge disconnected, malformed, missing-driver or reset baselines", () => {
    const state = createPreviousValueState();
    const consume = (seconds: number, overrides: Record<string, unknown> = {}) =>
      run(triggerDriverSwaps, state, seconds, timingValues(overrides));
    consume(0);
    expect(consume(1, { "race.competitor.connected": [true, false, true] })).toEqual([]);
    const swapped = { "race.competitor.driver-id": ["0:0", "7:1", "9:0"] };
    expect(consume(2, swapped)).toEqual([]);
    expect(consume(3, { "race.competitor.driver-id": ["0:0"] })).toEqual([]);
    expect(consume(4)).toEqual([]);
    expect(consume(5, { "race.competitor.driver-id": ["0:0", "", "9:0"] })).toEqual([]);
    expect(consume(6, swapped)).toEqual([]);
    expect(consume(7, { "race.competitor.car-index": [0, 7, 7] })).toEqual([]);
    expect(consume(8)).toEqual([]);
    expect(consume(2, swapped)).toEqual([]);
    expect(run(triggerDriverSwaps, createPreviousValueState(), 3, timingValues())).toEqual([]);
  });

  test("catalog reset does not turn a previous gap trend into a historical event", () => {
    const catalog = new RaceEventDetector();
    const closing = trend({ ahead: neighbour("7", 3, "closing", 0.5) });
    const relevant = (seconds: number, gapTrend: LiveGapTrendData | null, overrides: Record<string, unknown> = {}) =>
      catalog.detect(frame(seconds, timingValues(overrides)), undefined, gapTrend).events.filter(event => event.family === "Timings" || event.family === "DriverSwaps");
    expect(relevant(0, trend({}))).toEqual([]);
    expect(relevant(10, closing).map(event => event.eventKey)).toEqual(["gap-ahead-closing"]);
    catalog.reset();
    expect(relevant(20, closing, { "race.competitor.driver-id": ["0:0", "7:1", "9:0"] })).toEqual([]);
    expect(relevant(30, closing).filter(event => event.family === "Timings")).toEqual([]);
  });

  test("broadcast realtime driver index supplies swap identity and name despite stale entry-list index", () => {
    let now = 0;
    const broadcast = new AccBroadcastState({ now: () => now });
    broadcast.setSocketConnected(true);
    broadcast.apply({ type: "registration-result", connectionId: 1, success: true, readOnly: true, error: "" });
    broadcast.apply({ type: "entry-list", connectionId: 1, carIndexes: [7] });
    broadcast.apply({
      type: "realtime-update", eventIndex: 1, sessionIndex: 1, sessionType: 10, phase: 5,
      sessionTimeMs: 0, sessionEndTimeMs: 0, focusedCarIndex: 7,
      activeCameraSet: "", activeCamera: "", currentHudPage: "", replayPlaying: false,
      bestSessionLap: { timeMs: null, carIndex: 7, driverIndex: 0, splitsMs: [], isInvalid: true, isValidForBest: false, isOutlap: false, isInlap: false },
    });
    broadcast.apply({
      type: "entry-list-car", carIndex: 7, carModelType: 1, teamName: "Team", raceNumber: 7,
      cupCategory: 0, currentDriverIndex: 0, nationality: 1,
      drivers: [
        { firstName: "First", lastName: "Driver", shortName: "ONE", category: 0, nationality: 1 },
        { firstName: "Second", lastName: "Driver", shortName: "TWO", category: 0, nationality: 1 },
      ],
    });
    const car: AccBroadcastCar = {
      carIndex: 7, driverIndex: 0, driverCount: 2, gear: 1, worldPosX: 0, worldPosY: 0,
      yaw: 0, location: 2, kmh: 0, position: 3, cupPosition: 3, splinePosition: 0.1,
      laps: 4, deltaMs: 0, bestLapTimeMs: 90_000, lastLapTimeMs: 91_000,
      lastLapValid: true, currentLapTimeMs: 10_000,
    };
    const state = createPreviousValueState();
    const update = (driverIndex: number) => {
      broadcast.apply({ type: "realtime-car-update", ...car, driverIndex });
      const snapshot = broadcast.snapshot().extension;
      return {
        snapshot,
        events: run(triggerDriverSwaps, state, now / 1000, {
          "race.competitor.car-index": snapshot?.carIndex,
          "race.competitor.driver-id": snapshot?.driverId,
          "race.competitor.connected": snapshot?.connected,
        }),
      };
    };
    expect(update(0).events).toEqual([]);
    now = 1000;
    const swapped = update(1);
    expect(swapped.snapshot?.driverName).toEqual(["Second Driver"]);
    expect(swapped.events).toEqual([expect.objectContaining({
      eventKey: "driver-changed", payload: { competitorIndex: 7, previousDriverId: "7:0", driverId: "7:1" },
    })]);
    now = 2000;
    expect(update(1).events).toEqual([]);
    now = 3000;
    expect(update(255).events).toEqual([]);
    now = 4000;
    expect(update(0).events).toEqual([]);
  });

  test("does not invent watched opponents, unsupported ratings, or new F1 branches", () => {
    for (const trigger of [triggerWatchedOpponents, triggerRatings]) {
      const state = createPreviousValueState();
      expect(run(trigger, state, 0, timingValues({ "race.competitor.rating": [100, 200, 300] }))).toEqual([]);
      expect(run(trigger, state, 10, timingValues({
        "race.competitor.driver-id": ["0:0", "7:1", "9:0"],
        "race.competitor.rating": [200, 300, 400],
      }))).toEqual([]);
    }
    for (const trigger of [triggerTimings, triggerDriverSwaps]) {
      const state = createPreviousValueState();
      expect(run(trigger, state, 0, timingValues(), "f1-2025")).toEqual([]);
      expect(run(trigger, state, 10, timingValues({
        "timing.gap-ahead-ms": 1_000,
        "race.competitor.driver-id": ["0:0", "7:1", "9:0"],
      }), "f1-2025")).toEqual([]);
    }
  });

  describe("lap pace of the neighbours", () => {
    const pace = (lastLapDeltaS: number | null, source: "native" | "derived" = "native") =>
      ({ lastLapS: 90 + (lastLapDeltaS ?? 0), bestLapS: null, lastLapDeltaS, bestLapDeltaS: null, source });
    const playerPace = (lastLapS: number) => ({ lastLapS, bestLapS: null, lastLapDeltaS: null, bestLapDeltaS: null, source: "native" as const });
    const lapKeys = (state: PreviousValueState, seconds: number, lastLapS: number, ahead: number | null, behind: number | null, source: "native" | "derived" = "native") =>
      runTimings(state, seconds, {
        ...trend({ ahead: { ...neighbour("7", 3, "stable", null), pace: ahead === null ? null : pace(ahead, source) }, behind: { ...neighbour("8", 4, "stable", null), pace: behind === null ? null : pace(behind, source) } }),
        playerPace: playerPace(lastLapS),
      }, timingValues()).filter(event => event.eventKey === "lap-pace-neighbour");

    test("reports both neighbours when the player's last lap changes and again when either pace changes", () => {
      const state = createPreviousValueState();
      expect(lapKeys(state, 0, 90, -0.4, 0.5)).toEqual([]);
      expect(lapKeys(state, 100, 91, -0.4, 0.5).map(event => event.payload)).toEqual([
        { side: "ahead", deltaS: -0.4, source: "native" },
        { side: "behind", deltaS: 0.5, source: "native" },
      ]);
      expect(lapKeys(state, 101, 91, -0.4, 0.5)).toEqual([]);
      expect(lapKeys(state, 103, 91, -0.4, 0.6).map(event => event.payload)).toEqual([{ side: "behind", deltaS: 0.6, source: "native" }]);
      expect(lapKeys(state, 104, 91, -0.4, 0.7).map(event => event.payload)).toEqual([{ side: "behind", deltaS: 0.7, source: "native" }]);
      expect(lapKeys(state, 190, 92, -0.4, 0.7).map(event => event.payload)).toEqual([
        { side: "ahead", deltaS: -0.4, source: "native" },
        { side: "behind", deltaS: 0.7, source: "native" },
      ]);
    });

    test("reports the replacement car when the car behind changes", () => {
      const state = createPreviousValueState();
      lapKeys(state, 0, 90, null, 0.5);
      lapKeys(state, 100, 91, null, 0.5);
      const swapped = runTimings(state, 101, {
        ...trend({ behind: { ...neighbour("9", 4, "stable", null), pace: pace(0.8) } }),
        playerPace: playerPace(91),
      }, timingValues()).filter(event => event.eventKey === "lap-pace-neighbour");
      expect(swapped.map(event => event.payload)).toEqual([{ side: "behind", deltaS: 0.8, source: "native" }]);
    });

    test("stays silent below the 0.05 s threshold and for unknown deltas", () => {
      const state = createPreviousValueState();
      lapKeys(state, 0, 90, null, null);
      expect(lapKeys(state, 100, 91, -0.04, null)).toEqual([]);
      expect(lapKeys(state, 200, 92, 0.1, -0.1).map(event => event.payload)).toEqual([
        { side: "ahead", deltaS: 0.1, source: "native" },
        { side: "behind", deltaS: -0.1, source: "native" },
      ]);
    });

    test("carries the derived label so the wording does not claim official timing", () => {
      const state = createPreviousValueState();
      lapKeys(state, 0, 90, -0.5, null, "derived");
      expect(lapKeys(state, 100, 91, -0.5, null, "derived").map(event => event.payload)).toEqual([{ side: "ahead", deltaS: -0.5, source: "derived" }]);
    });

    test("skips a far car behind outside 5 s", () => {
      const state = createPreviousValueState();
      const at = (seconds: number, behindGap: number, lastLapS: number) =>
        runTimings(state, seconds, {
          ...trend({
            ahead: { ...neighbour("7", 3, "stable", null), pace: pace(-0.4) },
            behind: { ...neighbour("8", behindGap, "stable", null), pace: pace(0.5) },
          }),
          playerPace: playerPace(lastLapS),
        }, timingValues()).filter(event => event.eventKey === "lap-pace-neighbour");
      expect(at(0, 5, 90)).toEqual([]);
      expect(at(100, 5, 91).map(event => event.payload)).toEqual([
        { side: "ahead", deltaS: -0.4, source: "native" },
        { side: "behind", deltaS: 0.5, source: "native" },
      ]);
      expect(at(200, 5.01, 92).map(event => event.payload)).toEqual([{ side: "ahead", deltaS: -0.4, source: "native" }]);
    });
  });
});
