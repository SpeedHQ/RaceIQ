import { describe, expect, test } from "bun:test";
import { RaceEventDetector } from "@raceiq/live-engineer-core/race-events/detector";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";

type Values = Record<string, unknown>;
const READABLE: Values = {
  "timing.lap-number": 5, "timing.lap-fraction": 0.5, "timing.sector.current-index": 1, "race.pit-status": "out",
  "tire.temperature.core": [85, 85, 85, 85], "tire.temperature.surface.representative": [85, 85, 85, 85],
};
const LIMITS = { cliffPct: 40, deadPct: 20 };

const resolved = (semanticId: string, value: unknown, freshness: "fresh" | "stale"): ResolvedValue<unknown> => ({
  semanticId, value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness,
  confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
  provenance: {} as never, schemaVersion: "test", limitations: [],
}) as ResolvedValue<unknown>;

const drive = (simulator: GameId, base: Values, { limits = true, totalLaps }: { limits?: boolean; totalLaps?: number } = {}) => {
  const detector = new RaceEventDetector({ allowUnsupportedGame: true });
  if (limits) detector.setTireThresholds([LIMITS, LIMITS, LIMITS, LIMITS]);
  let second = 0;
  const step = (values: Values, staleWear: boolean) => {
    const entries = Object.entries({ ...READABLE, ...base, ...values }).filter(([, value]) => value !== undefined);
    const source = {
      simulator, sessionId: 1, streamId: "wear", sequence: second, observedAt: { domain: "wall-clock", milliseconds: second++ * 1000 },
      ids: entries.map(([id]) => id),
      values: entries.map(([id, value]) => resolved(id, value, staleWear && id === "tires.tire-wear" ? "stale" : "fresh")),
    } as LiveResolvedSemanticFrame;
    return detector.detect(source, undefined, null, null, null, undefined, totalLaps).events;
  };
  return (wear: unknown, values: Values = {}, staleWear = false) =>
    Array.from({ length: 6 }, () => step({ "tires.tire-wear": wear, ...values }, staleWear)).flat()
      .filter(({ eventKey }) => eventKey === "tyres-cliff" || eventKey === "tyres-dead")
      .map(({ eventKey, payload }) => [eventKey, payload.wheels]);
};

const all = (wear: number) => [wear, wear, wear, wear];
const EVERY_WHEEL = ["frontLeft", "frontRight", "rearLeft", "rearRight"];
const race: Values = { "session.session-type": "race", "race.is-race-on": true };
const GAMES: [GameId, Values][] = [
  ["f1-2025", { "session.session-type": "race", "timing.total-laps": 20 }], ["ac-evo", race], ["lmu", race], ["ams2", race], ["raceroom", race],
  ["fm-2023", { "race.is-race-on": true }],
];

describe("worn tires", () => {
  for (const [game, base] of GAMES) {
    test(`${game} calls the cliff, then dead tires, and starts over on a new set`, () => {
      const hold = drive(game, base);
      expect(hold(all(0.1))).toEqual([]);
      expect(hold([0.1, 0.65, 0.1, 0.1])).toEqual([["tyres-cliff", ["frontRight"]]]);
      expect(hold(all(0.7))).toEqual([]);
      expect(hold([0.7, 0.7, 0.85, 0.7])).toEqual([["tyres-dead", ["rearLeft"]]]);
      expect(hold(all(0.9))).toEqual([]);
      expect(hold(all(0))).toEqual([]);
      expect(hold(all(0.65))).toEqual([["tyres-cliff", EVERY_WHEEL]]);
    });
  }

  test("tires already worn on the first reading are called", () => {
    expect(drive("lmu", race)(all(0.85))).toEqual([["tyres-dead", EVERY_WHEEL]]);
  });

  test("a brief reading at the limit is not called", () => {
    const detector = new RaceEventDetector();
    detector.setTireThresholds([LIMITS, LIMITS, LIMITS, LIMITS]);
    const keys = [0.5, 0.65, 0.65, 0.5, 0.5, 0.5, 0.5].flatMap((wear, second) => {
      const entries = Object.entries({ ...READABLE, ...race, "tires.tire-wear": all(wear) });
      return detector.detect({
        simulator: "lmu", sessionId: 1, streamId: "brief", sequence: second, observedAt: { domain: "wall-clock", milliseconds: second * 1000 },
        ids: entries.map(([id]) => id), values: entries.map(([id, value]) => resolved(id, value, "fresh")),
      } as LiveResolvedSemanticFrame).events.filter(({ eventKey }) => eventKey === "tyres-cliff");
    });
    expect(keys).toEqual([]);
  });

  test("worn tires kept at a stop stay quiet until they are dead", () => {
    const hold = drive("lmu", race);
    expect(hold(all(0.65))).toEqual([["tyres-cliff", EVERY_WHEEL]]);
    expect(hold([0, 0, 0.65, 0.65], { "race.on-pit-road": true })).toEqual([]);
    expect(hold([0.1, 0.1, 0.7, 0.7])).toEqual([]);
    expect(hold([0.3, 0.3, 0.85, 0.7])).toEqual([["tyres-dead", ["rearLeft"]]]);
  });

  test("missing, impossible or stale wear is never called", () => {
    const hold = drive("lmu", race);
    for (const wear of [undefined, null, [-1, -1, -1, -1], [1.5, 2, NaN, 9], 0.9]) expect(hold(wear)).toEqual([]);
    expect(hold(all(0.9), {}, true)).toEqual([]);
  });

  test("no call without limits, outside a race or in the pits", () => {
    expect(drive("lmu", race, { limits: false })(all(0.9))).toEqual([]);
    expect(drive("lmu", { ...race, "session.session-type": "practice" })(all(0.9))).toEqual([]);
    expect(drive("lmu", { ...race, "race.on-pit-road": true })(all(0.9))).toEqual([]);
  });

  test("no call once the race ends on this lap", () => {
    expect(drive("f1-2025", { "session.session-type": "race", "timing.total-laps": 5 })(all(0.9))).toEqual([]);
    expect(drive("ac-evo", { ...race, "timing.is-last-lap": true })(all(0.9))).toEqual([]);
    expect(drive("lmu", { ...race, "race.finish-status": 1 })(all(0.9))).toEqual([]);
    expect(drive("fm-2023", { "race.is-race-on": true }, { totalLaps: 6 })(all(0.9))).toEqual([]);
    expect(drive("fm-2023", { "race.is-race-on": true }, { totalLaps: 7 })(all(0.9))).toEqual([["tyres-dead", EVERY_WHEEL]]);
  });

  test("games without a measured reading on track never call it", () => {
    for (const game of ["iracing", "acc", "gt7"] as const) expect(drive(game, race)(all(0.9))).toEqual([]);
  });
});

test("fuel that is short on its first reading is called at once", () => {
  const detector = new RaceEventDetector();
  const entries = Object.entries({
    ...race, "session.session-state": 5, "timing.session-time-remain": 600, "timing.last-lap": 100, "fuel.remaining-volume": 40, "fuel.fuel-per-lap": 10,
    "race.pit-status": "out", "race.flag-status": "green",
  });
  const { events } = detector.detect({
    simulator: "acc", sessionId: 1, streamId: "fuel", sequence: 0, observedAt: { domain: "wall-clock", milliseconds: 0 },
    ids: entries.map(([id]) => id), values: entries.map(([id, value]) => resolved(id, value, "fresh")),
  } as LiveResolvedSemanticFrame);
  expect(events.map(({ eventKey }) => eventKey)).toContain("fuel-box-required");
});
