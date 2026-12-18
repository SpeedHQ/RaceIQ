import { describe, expect, test } from "bun:test";
import { RaceEngineerTriggerCatalog } from "@raceiq/live-engineer-core/race-engineer-triggers/catalog";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveGapTrendData, LiveGapTrendNeighbour } from "@raceiq/shared/telemetry/live/gap-trend";
import { RaceEngineerTriggerFrame } from "../../src/race-engineer-triggers/frame";
import { createPreviousValueState, type PreviousValueState } from "@raceiq/live-engineer-core/race-engineer-triggers/common";
import type { RaceEngineerTriggerFunction } from "@raceiq/live-engineer-core/race-engineer-triggers/contracts";
import { triggerDriverSwaps, triggerRatings, triggerTimings, triggerWatchedOpponents } from "@raceiq/live-engineer-core/race-engineer-triggers/timing-opponent-triggers";
import { AccBroadcastState } from "@raceiq/capture-formats/acc/broadcast-state";
import type { AccBroadcastCar } from "@raceiq/shared/telemetry/acc-broadcast";

const neighbour = (carId: string | null, gapS: number, direction: LiveGapTrendNeighbour["direction"], closingSPerLap: number | null): LiveGapTrendNeighbour =>
  ({ carId, gapS, direction, closingSPerLap });
const trend = (sides: Partial<Pick<LiveGapTrendData, "ahead" | "behind">>): LiveGapTrendData =>
  ({ version: 1, state: "live", ahead: null, behind: null, ...sides });
const runTimings = (
  state: PreviousValueState,
  seconds: number,
  gapTrend: LiveGapTrendData | null,
  values: Record<string, unknown>,
  simulator: LiveResolvedSemanticFrame["simulator"] = "acc",
) => {
  const source = new RaceEngineerTriggerFrame({ ...frame(seconds, values), simulator });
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

const events = (catalog: RaceEngineerTriggerCatalog, source: LiveResolvedSemanticFrame) => catalog.consume(source).events;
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
  trigger: RaceEngineerTriggerFunction<PreviousValueState>,
  state: PreviousValueState,
  seconds: number,
  values: Record<string, unknown>,
  simulator: LiveResolvedSemanticFrame["simulator"] = "acc",
) => {
  const source = new RaceEngineerTriggerFrame({ ...frame(seconds, values), simulator });
  const result = trigger({ frame: source, context: source.context(), sessionTimeMs: seconds * 1_000 }, state);
  return result === null ? [] : "eventKey" in result ? [result] : result;
};

describe("ACC Race Engineer timing and opponent triggers", () => {
  test("emits one LapTimes lap-completed event with lap/time payload for valid and invalid laps", () => {
    const catalog = new RaceEngineerTriggerCatalog();
    events(catalog, frame(0, {}));
    const emitted = events(catalog, frame(1, { "timing.lap-number": 3, "timing.last-lap": 90.5 }));
    expect(emitted.filter((event) => event.family === "LapTimes")).toEqual([
      expect.objectContaining({ eventKey: "lap-completed", payload: { lap: 2, time: 90.5 } }),
    ]);

    const invalid = new RaceEngineerTriggerCatalog();
    events(invalid, frame(0, { "timing.current-lap-valid": false }));
    expect(events(invalid, frame(1, {
      "timing.lap-number": 3,
      "timing.last-lap": 90.5,
      "timing.current-lap-valid": true,
    })).filter((event) => event.family === "LapTimes")).toEqual([
      expect.objectContaining({ eventKey: "lap-completed", payload: { lap: 2, time: 90.5 } }),
    ]);

    const inPit = new RaceEngineerTriggerCatalog();
    events(inPit, frame(0, {}));
    expect(events(inPit, frame(1, {
      "timing.lap-number": 3,
      "race.pit-status": "in_pit",
    })).filter((event) => event.family === "LapTimes")).toHaveLength(0);
  });

  test("marks valid laps quicker than the best or the previous lap", () => {
    const catalog = new RaceEngineerTriggerCatalog();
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

  test("occasionally calls good pace mid-lap against the best lap's halfway split", () => {
    const catalog = new RaceEngineerTriggerCatalog();
    let sequence = 0;
    let lastLap = 0;
    const paceUpdates = (values: Record<string, unknown>) =>
      events(catalog, frame(sequence++, { "timing.last-lap": lastLap, "timing.current-lap-valid": true, ...values }))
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
    expect(drive(3, 45, 90)).toEqual([]);
    expect(drive(4, 45, 90)).toEqual([]);
    expect(drive(5, 46, 92)).toEqual([]);
    expect(drive(6, 45.2, 90.4)).toEqual([{ lap: 6, deltaMs: 200 }]);
  });

  test("emits one opponent lap-completed event per competitor increment, not fresh-array churn", () => {
    const catalog = new RaceEngineerTriggerCatalog();
    events(catalog, frame(0, { "race.competitor.laps-complete": [1] }));
    const increment = events(catalog, frame(1, { "race.competitor.laps-complete": [2] }));
    expect(increment.filter((event) => event.family === "Opponents")).toEqual([
      expect.objectContaining({ eventKey: "opponent-lap-completed", payload: { competitorIndex: 1, lap: 2 } }),
    ]);
    expect(events(catalog, frame(2, { "race.competitor.laps-complete": [2] })).filter((event) => event.family === "Opponents")).toHaveLength(0);
    expect(events(catalog, frame(3, { "race.competitor.laps-complete": [2] })).filter((event) => event.family === "Opponents")).toHaveLength(0);
  });

  test("calls a different-class car once when it closes inside the window, from any direction and at any speed", () => {
    const catalog = new RaceEngineerTriggerCatalog();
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
    const catalog = new RaceEngineerTriggerCatalog();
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
    const catalog = new RaceEngineerTriggerCatalog();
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
  test("announces closing and growing from tracker values for the ACC neighbours, then holds the 30 s cooldown", () => {
    const state = createPreviousValueState();
    const consume = (seconds: number, gapTrend: LiveGapTrendData | null) =>
      runTimings(state, seconds, gapTrend, timingValues());
    expect(consume(0, trend({ ahead: neighbour("7", 4.5, "closing", 0.5) }))).toEqual([expect.objectContaining({
      eventKey: "gap-ahead-closing",
      subjectId: "7",
      payload: { competitorIndex: 7, gapSeconds: 4.5, closingSPerLap: 0.5 },
    })]);
    expect(consume(10, trend({ ahead: neighbour("7", 4, "closing", 0.6) }))).toEqual([]);
    expect(consume(20, trend({ ahead: neighbour("7", 4, "opening", -0.4) }))).toEqual([]);
    expect(consume(31, trend({ ahead: neighbour("7", 4, "opening", -0.4), behind: neighbour("9", 3, "closing", 1.2) })).map(event => event.eventKey))
      .toEqual(["gap-ahead-growing", "gap-behind-closing"]);
    expect(consume(40, trend({ ahead: neighbour("7", 4, "opening", -0.4) }))).toEqual([]);
  });

  test("stays silent under the 0.3 s/lap threshold, beyond 5 s, without a reference lap, or with no tracker", () => {
    const state = createPreviousValueState();
    expect(runTimings(state, 0, trend({ ahead: neighbour("7", 4, "closing", 0.29) }), timingValues())).toEqual([]);
    expect(runTimings(state, 10, trend({ ahead: neighbour("7", 5.1, "closing", 2) }), timingValues())).toEqual([]);
    expect(runTimings(state, 20, trend({ ahead: neighbour("7", 4, "closing", null) }), timingValues())).toEqual([]);
    expect(runTimings(state, 30, null, timingValues())).toEqual([]);
    expect(runTimings(state, 40, trend({ ahead: neighbour("7", 4, "closing", 0.3) }), timingValues()).map(event => event.eventKey)).toEqual(["gap-ahead-closing"]);
  });

  test("a lapse below threshold re-arms the same trend after the cooldown; a replacement neighbour announces at once", () => {
    const state = createPreviousValueState();
    const closing = (car: string) => trend({ ahead: neighbour(car, 3, "closing", 0.5) });
    expect(runTimings(state, 0, closing("7"), timingValues())).toHaveLength(1);
    expect(runTimings(state, 10, trend({ ahead: neighbour("7", 3, "stable", 0.1) }), timingValues())).toEqual([]);
    expect(runTimings(state, 15, closing("7"), timingValues())).toEqual([]);
    expect(runTimings(state, 31, closing("7"), timingValues()).map(event => event.eventKey)).toEqual(["gap-ahead-closing"]);
    expect(runTimings(state, 32, closing("8"), timingValues()).map(event => event.subjectId)).toEqual(["8"]);
  });

  test("never announces under caution, in the pits, formation, spectating or outside a race, per game", () => {
    const closing = trend({ ahead: neighbour("7", 3, "closing", 0.5) });
    const green: Record<string, { simulator: LiveResolvedSemanticFrame["simulator"]; values: Record<string, unknown>; broken: Record<string, unknown>[] }> = {
      acc: { simulator: "acc", values: {}, broken: [{ "race.flag-status": "yellow" }, { "race.pit-status": "in_pit" }, { "session.session-state": 3 }, { "session.session-type": "qualifying" }, { "session.is-spectating": true }] },
      "ac-evo": { simulator: "ac-evo", values: { "race.flag-status": "none" }, broken: [{ "race.flag-status": "yellow" }, { "race.pit-status": "in_pit" }, { "race.flag-status": undefined }, { "session.session-type": "practice" }] },
      "f1-2025": { simulator: "f1-2025", values: { "race.safety-car-status": 0, "race.flag-status": "none" }, broken: [{ "race.safety-car-status": 3 }, { "race.safety-car-status": 1 }, { "race.flag-status": "yellow" }, { "race.pit-status": "in_pit" }, { "session.session-type": "qualifying" }] },
      iracing: { simulator: "iracing", values: { "session.session-state": 4, "session.session-flags": 0x4, "race.on-pit-road": false }, broken: [{ "session.session-state": 3 }, { "session.session-flags": 0x4 | 0x8 }, { "session.session-flags": 0x4 | 0x4000 }, { "session.session-flags": 0 }, { "race.on-pit-road": true }, { "session.session-type": "practice" }] },
    };
    for (const [game, { simulator, values, broken }] of Object.entries(green)) {
      expect(runTimings(createPreviousValueState(), 0, closing, timingValues(values), simulator).map(event => event.eventKey), game).toEqual(["gap-ahead-closing"]);
      for (const [index, override] of broken.entries()) {
        expect(runTimings(createPreviousValueState(), 0, closing, timingValues({ ...values, ...override }), simulator), `${game} #${index}`).toEqual([]);
      }
    }
  });

  test("AC Evo has no neighbour identity: subject is the side and competitorIndex is null", () => {
    const events = runTimings(createPreviousValueState(), 0, trend({ behind: neighbour(null, 2, "closing", 0.8) }), timingValues({ "race.flag-status": "none" }), "ac-evo");
    expect(events).toEqual([expect.objectContaining({ eventKey: "gap-behind-closing", subjectId: "behind", payload: { competitorIndex: null, gapSeconds: 2, closingSPerLap: 0.8 } })]);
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
    const catalog = new RaceEngineerTriggerCatalog();
    const closing = trend({ ahead: neighbour("7", 3, "closing", 0.5) });
    const relevant = (seconds: number, gapTrend: LiveGapTrendData | null, overrides: Record<string, unknown> = {}) =>
      catalog.consume(frame(seconds, timingValues(overrides)), undefined, gapTrend).events.filter(event => event.family === "Timings" || event.family === "DriverSwaps");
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
});
