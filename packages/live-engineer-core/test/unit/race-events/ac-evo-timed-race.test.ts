import { describe, expect, test } from "bun:test";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { RaceEventDetector } from "@raceiq/live-engineer-core/race-events/detector";

const resolved = (semanticId: string, value: unknown): ResolvedValue<unknown> => ({
  semanticId, value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh",
  confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
  provenance: {} as ResolvedValue<unknown>["provenance"], schemaVersion: "test", limitations: [],
});

const ONLINE_RACE = {
  "session.session-type": "race", "race.is-race-on": true, "race.is-timed-race": false, "race.pit-status": "out", "race.flag-status": "green",
  "timing.total-laps": 0, "timing.lap-number": 1, "timing.last-lap": 0, "timing.is-last-lap": false, "timing.current-lap": 0,
  "timing.lap-fraction": 0.1, "timing.current-lap-valid": true, "race.race-position": 14,
  "fuel.remaining-volume": 40, "fuel.fuel-per-lap": 4, "fuel.laps-remaining": 10,
};

/** Keeps every override until it is changed, like the live feed. */
const race = (initial: Record<string, unknown> = {}) => {
  const detector = new RaceEventDetector();
  const values: Record<string, unknown> = { ...ONLINE_RACE, ...initial };
  let sequence = 0;
  return (seconds: number, changes: Record<string, unknown> = {}) => {
    Object.assign(values, changes);
    const entries = Object.entries(values);
    const frame: LiveResolvedSemanticFrame = {
      simulator: "ac-evo", sessionId: 1, streamId: "s", sequence: sequence++,
      observedAt: { domain: "wall-clock", milliseconds: seconds * 1000 },
      ids: entries.map(([id]) => id), values: entries.map(([id, value]) => resolved(id, value)),
    };
    return detector.detect(frame).events.map((event) => [event.eventKey, event.payload] as const);
  };
};
const clock = (ms: number) => ({ "timing.session-time-left-ms": ms });
const keys = (events: readonly (readonly [string, unknown])[]) => events.map(([key]) => key);

describe("AC Evo online timed race", () => {
  test("time left is called from green to zero, not in the lobby wait or overtime", () => {
    const step = race();
    step(0, clock(-4_000));
    step(1, clock(90_000));
    expect(keys(step(31, clock(59_000)))).not.toContain("race-time-remaining");
    step(90, clock(-100_000));
    step(160, clock(1_200_000));
    expect(step(460, clock(900_000)).find(([key]) => key === "race-time-remaining")?.[1]).toMatchObject({ minutesRemaining: 15 });
    step(500, { ...clock(860_000), "timing.lap-number": 2, "timing.last-lap": 140 });
    step(1_359, clock(500));
    step(1_360, clock(350_000));
    expect(keys(step(1_411, { ...clock(299_000), "fuel.laps-remaining": 1 }))).toEqual([]);
  });

  test("the final lap is called at the line when time runs out on it, and the later flag stays silent", () => {
    const step = race({ "timing.lap-number": 8, "timing.last-lap": 141, "race.race-position": 3 });
    step(0, clock(210_000));
    expect(step(143, { ...clock(67_000), "timing.lap-number": 9 })).toContainEqual(["final-lap", { lap: 9 }]);
    expect(keys(step(250, { ...clock(300_000), "timing.is-last-lap": true }))).not.toContain("final-lap");
  });

  test("a race that goes on after the time ran out calls its last lap at the line, not at the late flag", () => {
    const step = race({ "timing.lap-number": 4, "timing.last-lap": 110, "race.race-position": 14 });
    step(0, clock(212_000));
    step(181, { ...clock(31_600), "timing.lap-number": 5 });
    step(212, clock(500));
    step(213, clock(276_000));
    expect(step(289, { ...clock(200_000), "timing.lap-number": 6 })).toContainEqual(["final-lap", { lap: 6 }]);
    expect(keys(step(385, { ...clock(277_000), "timing.is-last-lap": true }))).not.toContain("final-lap");
    step(399, { "timing.is-last-lap": false });
    expect(keys(step(400, { ...clock(262_000), "timing.lap-number": 7 }))).not.toContain("final-lap");
  });

  test.each([0, 500, -1, 3_600_000])("a race run to laps calls only its last lap with the clock at %d ms", (leftMs) => {
    const step = race({ ...clock(leftMs), "timing.total-laps": 5 });
    const called: number[] = [];
    for (let lap = 1; lap <= 5; lap += 1) {
      for (let part = 0; part < 4; part += 1) {
        const events = step(lap * 100 + part * 25, { "timing.lap-number": lap, "timing.last-lap": lap > 1 ? 100 : 0, "timing.is-last-lap": lap === 5 });
        if (keys(events).includes("final-lap")) called.push(lap);
      }
    }
    expect(called).toEqual([5]);
  });

  test("nothing about time or laps is called while parked in the garage", () => {
    const step = race({ "timing.lap-number": 2, "timing.last-lap": 141, "race.pit-status": "in_pit" });
    step(0, clock(700_000));
    expect(keys(step(101, clock(599_000)))).not.toContain("race-time-remaining");
    expect(keys(step(200, { "timing.is-last-lap": true }))).not.toContain("final-lap");
    expect(step(400, { ...clock(299_000), "race.pit-status": "out" }).find(([key]) => key === "race-time-remaining")?.[1]).toMatchObject({ minutesRemaining: 5 });
  });

  test("the last-lap flag still calls it when the clock left the last lap open", () => {
    const step = race({ "timing.lap-number": 8, "timing.last-lap": 141, "race.race-position": 3 });
    step(0, clock(260_000));
    expect(keys(step(143, { ...clock(120_000), "timing.lap-number": 9 }))).not.toContain("final-lap");
    expect(keys(step(250, { ...clock(13_000), "timing.is-last-lap": true }))).toContain("final-lap");
  });

  test.each(["practice", "qualifying"])("%s positions are called only right after an own lap", (type) => {
    const step = race({ "session.session-type": type, "timing.current-lap": 130, "race.race-position": 16 });
    step(0);
    expect(keys(step(1, { "race.race-position": 15 }))).toEqual([]);
    expect(step(2, { "timing.current-lap": 0.4, "race.race-position": 11 })).toEqual([["position-changed", { position: 11, previous: 15, scope: "lap-time" }]]);
    expect(keys(step(30, { "timing.current-lap": 28, "race.race-position": 12 }))).toEqual([]);
  });

  test("positions are called while racing, without formation shuffles or a flash of P1", () => {
    const step = race(clock(-100_000));
    step(0);
    expect(keys(step(1, { "race.race-position": 12 }))).toEqual([]);
    step(2, { ...clock(1_200_000), "race.race-position": 9 });
    expect(step(10, { "race.race-position": 8 })).toEqual([["position-changed", { position: 8, previous: 9, scope: "overall" }]]);
    expect(keys(step(11, { "race.race-position": 1 }))).toEqual([]);
    expect(keys(step(40, { "race.race-position": 1 }))).toEqual([]);
    expect(keys(step(41, { "race.race-position": 8 }))).toEqual([]);
    expect(keys(step(60))).toEqual([]);
    expect(step(61, { "race.race-position": 7 })).toEqual([["position-changed", { position: 7, previous: 8, scope: "overall" }]]);
  });

  test("a track cut is called once per lap, never in the pits or as a one-frame flicker", () => {
    const step = race({ "timing.lap-number": 3 });
    step(0);
    step(1, { "timing.current-lap-valid": false });
    expect(keys(step(1.1, { "timing.current-lap-valid": true }))).toEqual([]);
    step(10, { "timing.current-lap-valid": false });
    expect(step(10.3)).toEqual([["track-cut", { lap: 3 }]]);
    expect(keys(step(20))).toEqual([]);
    step(100, { "timing.lap-number": 4 });
    expect(keys(step(101))).toEqual([]);
    step(102, { "timing.current-lap-valid": true });
    step(110, { "timing.current-lap-valid": false });
    expect(step(110.3)).toEqual([["track-cut", { lap: 4 }]]);
    step(200, { "timing.lap-number": 5, "timing.current-lap-valid": true, "race.pit-status": "in_pit" });
    step(201, { "timing.current-lap-valid": false });
    expect(keys(step(202))).not.toContain("track-cut");
  });

  test.each(["race", "qualifying", "practice"])("mid-lap pace in %s with invalid laps", (session) => {
    const step = race({ "session.session-type": session, "timing.lap-number": 2, "timing.current-lap-valid": false, ...clock(900_000) });
    step(0);
    step(60, { "timing.lap-fraction": 0.4, "timing.current-lap": 69 });
    step(61, { "timing.lap-fraction": 0.5, "timing.current-lap": 70 });
    step(130, { "timing.lap-number": 3, "timing.lap-fraction": 0, "timing.current-lap": 0, "timing.last-lap": 141 });
    step(190, { "timing.lap-fraction": 0.4, "timing.current-lap": 68 });
    expect(keys(step(191, { "timing.lap-fraction": 0.5, "timing.current-lap": 69 }))).toEqual(["pace-update"]);
  });

  test("low fuel is called once it lasts, not while the tank is refilled on the grid", () => {
    const step = race({ ...clock(900_000), "timing.lap-number": 2 });
    step(0);
    step(1, { "fuel.remaining-volume": 6 });
    expect(keys(step(1.5, { "fuel.remaining-volume": 3 }))).toEqual([]);
    expect(keys(step(2, { "fuel.remaining-volume": 0 }))).toEqual([]);
    expect(keys(step(4, { "fuel.remaining-volume": 40 }))).toEqual([]);
    step(100, { "fuel.remaining-volume": 7.9 });
    expect(keys(step(104))).toEqual(["fuel-low"]);
  });
});
