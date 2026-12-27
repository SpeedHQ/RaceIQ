import { describe, expect, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { RaceEventDetector } from "@raceiq/live-engineer-core/race-events/detector";

const resolved = (semanticId: string, value: unknown): ResolvedValue<unknown> => ({
  semanticId, value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh",
  confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
  provenance: {} as ResolvedValue<unknown>["provenance"], schemaVersion: "test", limitations: [],
});

const harness = (simulator: GameId, base: Record<string, unknown>) => {
  const catalog = new RaceEventDetector();
  let sequence = 0;
  return (seconds: number, overrides: Record<string, unknown> = {}) => {
    const entries = Object.entries({ ...base, ...overrides });
    const source: LiveResolvedSemanticFrame = {
      simulator, sessionId: 1, streamId: "s", sequence: sequence++,
      observedAt: { domain: "wall-clock", milliseconds: seconds * 1000 },
      ids: entries.map(([id]) => id), values: entries.map(([id, value]) => resolved(id, value)),
    };
    return catalog.detect(source).events.map((event) => ({ family: event.family, eventKey: event.eventKey, payload: event.payload }));
  };
};

const race = { "session.session-type": "race", "race.is-race-on": true };
const keysOf = (events: readonly { family: string; eventKey: string }[], family: string) => events.filter((event) => event.family === family).map((event) => event.eventKey);

describe("race-finished placement", () => {
  test("ACC finishes at the first line crossing under the checkered flag", () => {
    const step = harness("acc", { ...race, "session.session-state": 5, "race.flag-status": "green", "timing.lap-number": 10, "race.race-position": 4 });
    step(0);
    expect(keysOf(step(1, { "race.flag-status": "checkered" }), "SessionEndMessages")).toEqual([]);
    const finished = step(2, { "race.flag-status": "checkered", "timing.lap-number": 11 }).filter((event) => event.family === "SessionEndMessages");
    expect(finished).toEqual([{ family: "SessionEndMessages", eventKey: "race-finished", payload: { position: 4 } }]);
    expect(keysOf(step(3, { "race.flag-status": "checkered", "timing.lap-number": 12 }), "SessionEndMessages")).toEqual([]);
  });

  test("iRacing finishes at the line crossing after the checkered session flag", () => {
    const step = harness("iracing", { ...race, "session.session-flags": 0x4, "timing.lap-number": 20, "race.race-position": 9, "race.player-class-position": 2 });
    step(0);
    expect(keysOf(step(1, { "session.session-flags": 0x1 }), "SessionEndMessages")).toEqual([]);
    const events = step(2, { "session.session-flags": 0x1, "timing.lap-number": 21 }).filter((event) => event.family === "SessionEndMessages");
    expect(events).toEqual([{ family: "SessionEndMessages", eventKey: "race-finished", payload: { position: 2 } }]);
  });

  test("F1, LMU and AMS2 finish when the player's classification flips to finished", () => {
    for (const [simulator, statusId, racing, finished] of [
      ["f1-2025", "race.result-status", 2, 3],
      ["lmu", "race.finish-status", 0, 1],
      ["ams2", "race.finish-status", 0, 1],
    ] as const) {
      const step = harness(simulator, { ...race, [statusId]: racing, "race.race-position": 6 });
      step(0);
      expect(step(1, { [statusId]: finished }).filter((event) => event.family === "SessionEndMessages"))
        .toEqual([{ family: "SessionEndMessages", eventKey: "race-finished", payload: { position: 6 } }]);
      expect(keysOf(step(2, { [statusId]: finished }), "SessionEndMessages")).toEqual([]);
    }
  });

  test("AMS2 string finish status: finished fires once, retired and disqualified do not", () => {
    for (const [status, expected] of [["1", ["race-finished"]], ["2", []], ["3", []]] as const) {
      const step = harness("ams2", { ...race, "race.finish-status": "0", "race.race-position": 6 });
      step(0);
      expect(keysOf(step(1, { "race.finish-status": status }), "SessionEndMessages")).toEqual([...expected]);
      expect(keysOf(step(2, { "race.finish-status": status }), "SessionEndMessages")).toEqual([]);
    }
  });

  test("a DNF or non-race session is not a finish", () => {
    const dnf = harness("lmu", { ...race, "race.finish-status": 0 });
    dnf(0);
    expect(keysOf(dnf(1, { "race.finish-status": 2 }), "SessionEndMessages")).toEqual([]);
    const practice = harness("f1-2025", { "session.session-type": "practice", "race.result-status": 2 });
    practice(0);
    expect(keysOf(practice(1, { "race.result-status": 3 }), "SessionEndMessages")).toEqual([]);
  });
});

describe("race start and final lap", () => {
  test("LMU announces formation then green from the game phase", () => {
    const step = harness("lmu", { ...race, "session.game-phase": 2, "timing.lap-number": 0 });
    step(0);
    expect(keysOf(step(1, { "session.game-phase": 3 }), "LapCounter")).toEqual(["pre-lights"]);
    expect(keysOf(step(2, { "session.game-phase": 4 }), "LapCounter")).toEqual([]);
    expect(keysOf(step(3, { "session.game-phase": 5 }), "LapCounter")).toEqual(["green-flag"]);
    expect(keysOf(step(4, { "session.game-phase": 6 }), "LapCounter")).toEqual([]);
    expect(keysOf(step(5, { "session.game-phase": 5 }), "LapCounter")).toEqual([]);
  });

  test.each(["race", "race-2"])("LMU %s: string game phases announce formation and green once", (sessionType) => {
    const step = harness("lmu", { "session.session-type": sessionType, "session.game-phase": "2", "timing.lap-number": 0 });
    step(0);
    const calls = ["3", "3", "4", "5", "5"].flatMap((phase, index) => keysOf(step(index + 1, { "session.game-phase": phase }), "LapCounter"));
    expect(calls).toEqual(["pre-lights", "green-flag"]);
  });

  test("LMU practice stays silent through formation and green", () => {
    const step = harness("lmu", { "session.session-type": "practice-1", "session.game-phase": "2", "timing.lap-number": 0 });
    step(0);
    expect(["3", "5"].flatMap((phase, index) => keysOf(step(index + 1, { "session.game-phase": phase }), "LapCounter"))).toEqual([]);
  });

  test("F1 announces green at lights out", () => {
    const step = harness("f1-2025", { ...race, "timing.lap-number": 1, "timing.total-laps": 5 });
    step(0);
    expect(keysOf(step(1, { "race.race-start-at": 120.5 }), "LapCounter")).toEqual(["green-flag"]);
    expect(keysOf(step(2, { "race.race-start-at": 120.5 }), "LapCounter")).toEqual([]);
  });

  test("iRacing announces the final lap on the white flag", () => {
    const step = harness("iracing", { ...race, "session.session-state": 4, "session.session-flags": 0x4, "timing.lap-number": 9 });
    step(0);
    expect(keysOf(step(1, { "session.session-flags": 0x2, "timing.lap-number": 10 }), "LapCounter")).toEqual(["final-lap"]);
    expect(keysOf(step(2, { "session.session-flags": 0x2, "timing.lap-number": 10 }), "LapCounter")).toEqual([]);
  });

  test("ACC announces the final lap from the scheduled lap count", () => {
    const step = harness("acc", { ...race, "session.session-state": 5, "timing.lap-number": 4, "timing.total-laps": 5 });
    step(0);
    expect(keysOf(step(1, { "timing.lap-number": 5 }), "LapCounter")).toEqual(["final-lap"]);
  });
});

describe("Forza fuel", () => {
  test("low, critical and pit-this-lap calls come from derived laps remaining", () => {
    const step = harness("fm-2023", { ...race, "fuel.laps-remaining": 3, "timing.lap-number": 7 });
    step(0);
    expect(keysOf(step(1, { "fuel.laps-remaining": 1.8 }), "Fuel")).toEqual(["fuel-low"]);
    expect(keysOf(step(2, { "fuel.laps-remaining": 0.9 }), "Fuel")).toEqual(["fuel-critical"]);
    expect(keysOf(step(3, { "fuel.laps-remaining": 0.8, "timing.lap-number": 8 }), "Fuel")).toEqual(["pit-this-lap"]);
  });
});
