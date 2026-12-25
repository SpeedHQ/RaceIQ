import { describe, expect, test } from "bun:test";
import { createPreviousValueState } from "@raceiq/live-engineer-core/race-events/common";
import type { RaceEventContextV1, RaceEventDraftV1, RaceEventDetectFunction, RaceEventInputV1, RaceEventResultV1 } from "@raceiq/live-engineer-core/race-events/contracts";
import type { PreviousValueState } from "@raceiq/live-engineer-core/race-events/common";
import { RaceEventFrame } from "../../../src/race-events/frame";
import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { familyTrigger } from "../../../src/race-events/dispatch";
const triggerConditionsMonitor = familyTrigger("ConditionsMonitor");
const triggerEngineMonitor = familyTrigger("EngineMonitor");
const triggerFlagsMonitor = familyTrigger("FlagsMonitor");
const triggerOvertakingAidsMonitor = familyTrigger("OvertakingAidsMonitor");
const triggerPenalties = familyTrigger("Penalties");
const triggerTyreMonitor = familyTrigger("TyreMonitor");

const GAMES = ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu", "ams2", "gt7"] as const;
type Game = (typeof GAMES)[number];
type Values = Record<string, unknown>;
const STALE = Symbol("stale");

const resolved = (semanticId: string, value: unknown): ResolvedValue<unknown> => ({ semanticId, value: value === STALE ? null : value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: value === STALE ? "stale" : "fresh", confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 }, provenance: {} as ResolvedValue<unknown>["provenance"], schemaVersion: "test", limitations: [] });
const buildFrame = (simulator: Game, values: Values): RaceEventFrame => {
  const entries = Object.entries(values);
  const source: LiveResolvedSemanticFrame = { simulator, sessionId: 1, streamId: "fixtures", sequence: 0, observedAt: { domain: "wall-clock", milliseconds: 0 }, ids: entries.map(([id]) => id), values: entries.map(([id, value]) => resolved(id, value)) };
  return new RaceEventFrame(source);
};

const makeInput = (simulator: Game, values: Values, ms: number, context: Partial<RaceEventContextV1> = {}): RaceEventInputV1 => ({
  frame: buildFrame(simulator, values),
  context: { simulator, sessionActive: true, formation: false, caution: false, pit: false, spectating: false, ...context },
  sessionTimeMs: ms,
});
const run = (trigger: RaceEventDetectFunction<PreviousValueState>, state: PreviousValueState, simulator: Game, values: Values, ms: number, context: Partial<RaceEventContextV1> = {}) =>
  trigger(makeInput(simulator, values, ms, context), state);

const ids = (...values: string[]): TelemetryVariableId[] => values as TelemetryVariableId[];
const draftOf = (result: RaceEventResultV1): RaceEventDraftV1 | null => (result === null || Array.isArray(result) ? null : (result as RaceEventDraftV1));
const SURFACE_GAMES: readonly Game[] = ["fm-2023", "lmu", "ams2"];
const CORE_GAMES = GAMES.filter((game) => !SURFACE_GAMES.includes(game));

const NO_DATA: Record<"tyre" | "engine" | "penalties" | "flags" | "rain", readonly Game[]> = {
  tyre: ["iracing", "gt7"],
  engine: ["fm-2023", "f1-2025", "lmu", "ams2", "gt7"],
  penalties: ["fm-2023", "ac-evo", "iracing", "lmu", "ams2", "gt7"],
  flags: ["fm-2023", "ams2", "gt7"],
  rain: ["fm-2023", "ac-evo", "ams2", "gt7"],
};
const expectFires = (actual: unknown, game: Game, family: keyof typeof NO_DATA, expected: object): void => {
  if (NO_DATA[family].includes(game)) expect(actual).toBeNull();
  else expect(actual).toMatchObject(expected);
};
const expectFiresExactly = (actual: unknown, game: Game, family: keyof typeof NO_DATA, expected: object): void => {
  if (NO_DATA[family].includes(game)) expect(actual).toBeNull();
  else expect(actual).toEqual(expected);
};

describe("tyre monitor", () => {
  const tyreValues = (game: Game, lap: number, sector: number | undefined, temp: number | number[]): Values => {
    const temps = Array.isArray(temp) ? temp : [temp, temp, temp, temp];
    const values: Values = { "timing.lap-number": lap, [SURFACE_GAMES.includes(game) ? "tire.temperature.surface.representative" : "tire.temperature.core"]: temps };
    if (sector !== undefined) Object.assign(values, game === "ac-evo" ? { "timing.lap-fraction": sector === 2 ? 0.5 : 0.1 } : { "timing.sector.current-index": sector });
    return values;
  };

  for (const game of CORE_GAMES) {
    const arm = (temp = 85) => { const s = createPreviousValueState(); expect(run(triggerTyreMonitor, s, game, tyreValues(game, 1, 2, temp), 0)).toBeNull(); return s; };
    const evidence = ids("timing.lap-number", game === "ac-evo" ? "timing.lap-fraction" : "timing.sector.current-index", "tire.temperature.core");
    const sectorPayload = game === "ac-evo" ? {} : { sector: 2 };

    test(`${game} tyres-cold: fires a warning at core average 70 on sector 2 two laps after arming, silent at 70.01`, () => {
      expectFiresExactly(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, 2, 70), 1000), game, "tyre", { eventKey: "tyres-cold", payload: { lap: 3, temperature: 70, ...sectorPayload }, evidenceSemanticIds: evidence });
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, 2, 70.01), 1000)).toBeNull();
    });
    test(`${game} tyres-hot: fires a warning at core average 100, silent at 99.99`, () => {
      expectFiresExactly(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, 2, 100), 1000), game, "tyre", { eventKey: "tyres-hot", payload: { lap: 3, temperature: 100, ...sectorPayload }, evidenceSemanticIds: evidence });
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, 2, 99.99), 1000)).toBeNull();
    });
    test(`${game} tyres-cooking: fires a critical at core average 180, still hot at 179.99 when first eligible`, () => {
      expectFiresExactly(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, 2, 180), 1000), game, "tyre", { eventKey: "tyres-cooking", payload: { lap: 3, temperature: 180, ...sectorPayload }, evidenceSemanticIds: evidence });
      const s = arm(120);
      expectFires(run(triggerTyreMonitor, s, game, tyreValues(game, 3, 2, 179.99), 1000), game, "tyre", { eventKey: "tyres-hot" });
      expectFires(run(triggerTyreMonitor, s, game, tyreValues(game, 3, 2, 180), 2000), game, "tyre", { eventKey: "tyres-cooking" });
    });
    test(`${game} tyres: silent one lap after arming (needs 2 laps), outside sector 2, in pit, or without sector`, () => {
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 2, 2, 120), 1000)).toBeNull();
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, 1, 60), 1000)).toBeNull();
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, 0, 60), 1000)).toBeNull();
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, undefined, 60), 1000)).toBeNull();
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, 2, 60), 1000, { pit: true })).toBeNull();
    });
    test(`${game} tyres: the arming sample never fires, silent when core temps are not four finite numbers or stale`, () => {
      const s = createPreviousValueState();
      expect(run(triggerTyreMonitor, s, game, tyreValues(game, 1, 2, 60), 0)).toBeNull();
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, 2, [60, 60, 60]), 1000)).toBeNull();
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, 2, [60, 60, 60, Number.NaN]), 1000)).toBeNull();
      expect(run(triggerTyreMonitor, arm(), game, { ...tyreValues(game, 3, 2, 60), "tire.temperature.core": STALE }, 1000)).toBeNull();
      expect(run(triggerTyreMonitor, arm(), game, { ...tyreValues(game, 3, 2, 60), "timing.lap-number": STALE }, 1000)).toBeNull();
    });
    test(`${game} tyres: averages four corners (60,60,60,100 = 70 is cold; 60,70,80,90 = 75 is normal)`, () => {
      expectFires(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, 2, [60, 60, 60, 100]), 1000), game, "tyre", { eventKey: "tyres-cold", payload: { temperature: 70 } });
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, 2, [60, 70, 80, 90]), 1000)).toBeNull();
    });
    test(`${game} tyres: fires once per bucket change, never for a return to normal, and fires again on the next change`, () => {
      const s = arm();
      expectFires(run(triggerTyreMonitor, s, game, tyreValues(game, 3, 2, 65), 1000), game, "tyre", { eventKey: "tyres-cold" });
      expect(run(triggerTyreMonitor, s, game, tyreValues(game, 3, 2, 60), 2000)).toBeNull();
      expect(run(triggerTyreMonitor, s, game, tyreValues(game, 4, 2, 85), 3000)).toBeNull();
      expectFires(run(triggerTyreMonitor, s, game, tyreValues(game, 4, 2, 110), 4000), game, "tyre", { eventKey: "tyres-hot", payload: { lap: 4, temperature: 110, ...sectorPayload } });
      expectFires(run(triggerTyreMonitor, s, game, tyreValues(game, 4, 2, 190), 5000), game, "tyre", { eventKey: "tyres-cooking" });
    });
    test(`${game} tyres: hot from lap 1 is announced once when first eligible`, () => {
      const s = arm(120);
      expect(run(triggerTyreMonitor, s, game, tyreValues(game, 2, 2, 120), 1000)).toBeNull();
      expectFires(run(triggerTyreMonitor, s, game, tyreValues(game, 3, 2, 120), 2000), game, "tyre", { eventKey: "tyres-hot", payload: { lap: 3 } });
      expect(run(triggerTyreMonitor, s, game, tyreValues(game, 4, 2, 120), 3000)).toBeNull();
    });
    test(`${game} tyres: a sample outside sector 2 or in pit keeps the previous bucket, so the change still fires on the next valid sample`, () => {
      const s = arm();
      expect(run(triggerTyreMonitor, s, game, tyreValues(game, 3, 1, 65), 1000)).toBeNull();
      expect(run(triggerTyreMonitor, s, game, tyreValues(game, 3, 2, 65), 2000, { pit: true })).toBeNull();
      expectFires(run(triggerTyreMonitor, s, game, tyreValues(game, 3, 2, 65), 3000), game, "tyre", { eventKey: "tyres-cold" });
    });
    test(`${game} tyres: never fires when the arming sample had no lap number`, () => {
      const s = createPreviousValueState();
      run(triggerTyreMonitor, s, game, { ...tyreValues(game, 1, 2, 85), "timing.lap-number": undefined }, 0);
      expect(run(triggerTyreMonitor, s, game, tyreValues(game, 9, 2, 120), 1000)).toBeNull();
    });
  }

  for (const game of SURFACE_GAMES) {
    const arm = (temp = 85, lap = 1) => { const s = createPreviousValueState(); expect(run(triggerTyreMonitor, s, game, tyreValues(game, lap, 2, temp), 0)).toBeNull(); return s; };
    const evidence = ids("timing.lap-number", "tire.temperature.surface.representative");
    test(`${game} tyres-cold: fires a warning at surface average 70 on the next lap, silent at 70.01`, () => {
      expectFiresExactly(run(triggerTyreMonitor, arm(), game, tyreValues(game, 2, 0, 70), 1000), game, "tyre", { eventKey: "tyres-cold", payload: { lap: 2, temperature: 70 }, evidenceSemanticIds: evidence });
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 2, 0, 70.01), 1000)).toBeNull();
    });
    test(`${game} tyres-hot: fires an info at surface average 100 on the next lap, silent at 99.99`, () => {
      expectFiresExactly(run(triggerTyreMonitor, arm(), game, tyreValues(game, 2, 0, 100), 1000), game, "tyre", { eventKey: "tyres-hot", payload: { lap: 2, temperature: 100 }, evidenceSemanticIds: evidence });
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 2, 0, 99.99), 1000)).toBeNull();
    });
    test(`${game} tyres-cooking: fires a warning at surface average 180 on the next lap, silent at 179.99 after hot`, () => {
      expectFiresExactly(run(triggerTyreMonitor, arm(), game, tyreValues(game, 2, 0, 180), 1000), game, "tyre", { eventKey: "tyres-cooking", payload: { lap: 2, temperature: 180 }, evidenceSemanticIds: evidence });
      expect(run(triggerTyreMonitor, arm(120), game, tyreValues(game, 2, 0, 179.99), 1000)).toBeNull();
    });
    test(`${game} tyres: needs no sector, is silent on the arming lap, in pit, and with stale or malformed temps`, () => {
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 1, 2, 60), 1000)).toBeNull();
      expectFires(run(triggerTyreMonitor, arm(), game, tyreValues(game, 2, undefined, 60), 1000), game, "tyre", { eventKey: "tyres-cold" });
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 2, 0, 60), 1000, { pit: true })).toBeNull();
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 2, 0, [60, 60, 60]), 1000)).toBeNull();
      expect(run(triggerTyreMonitor, arm(), game, { ...tyreValues(game, 2, 0, 60), "tire.temperature.surface.representative": STALE }, 1000)).toBeNull();
    });
    test(`${game} tyres: reads surface temperatures only, ignoring core temperatures`, () => {
      const values = { "timing.lap-number": 2, "tire.temperature.core": [60, 60, 60, 60] };
      expect(run(triggerTyreMonitor, arm(), game, values, 1000)).toBeNull();
    });
    test(`${game} tyres: a bucket change inside one lap is lost - the next lap sees an unchanged bucket and stays silent`, () => {
      const s = arm();
      expect(run(triggerTyreMonitor, s, game, tyreValues(game, 1, 2, 60), 1000)).toBeNull();
      expect(run(triggerTyreMonitor, s, game, tyreValues(game, 2, 2, 60), 2000)).toBeNull();
    });
    test(`${game} tyres: a change that lands on the first sample of a new lap fires once, stays silent on repeats, and announces tyres-normal (surface games have no normal exclusion) on the next lap change`, () => {
      const s = arm();
      expectFires(run(triggerTyreMonitor, s, game, tyreValues(game, 2, 0, 60), 1000), game, "tyre", { eventKey: "tyres-cold" });
      expect(run(triggerTyreMonitor, s, game, tyreValues(game, 2, 0, 60), 2000)).toBeNull();
      expectFires(run(triggerTyreMonitor, s, game, tyreValues(game, 3, 0, 85), 3000), game, "tyre", { eventKey: "tyres-normal" });
      expectFires(run(triggerTyreMonitor, s, game, tyreValues(game, 4, 0, 110), 4000), game, "tyre", { eventKey: "tyres-hot", payload: { lap: 4, temperature: 110 } });
    });
  }
});

describe("engine monitor", () => {
  const engine = (temp: unknown): Values => ({ "engine.coolant-temperature": temp });
  for (const game of GAMES) {
    test(`${game} water-temperature-hot: fires a critical at coolant 110 after 120 s, silent at 109.99, and only once until it clears`, () => {
      const s = createPreviousValueState();
      expect(run(triggerEngineMonitor, s, game, engine(90), 0)).toBeNull();
      expect(run(triggerEngineMonitor, s, game, engine(109.99), 120000)).toBeNull();
      expectFiresExactly(run(triggerEngineMonitor, s, game, engine(110), 121000), game, "engine", { eventKey: "water-temperature-hot", payload: { temperature: 110 }, evidenceSemanticIds: ["engine.coolant-temperature"] });
      expect(run(triggerEngineMonitor, s, game, engine(130), 122000)).toBeNull();
    });
    test(`${game} water-temperature-clear: fires an info at coolant 100 after a hot call, silent at 100.01, and re-arms for the next hot call`, () => {
      const s = createPreviousValueState();
      run(triggerEngineMonitor, s, game, engine(90), 0);
      expectFires(run(triggerEngineMonitor, s, game, engine(115), 120000), game, "engine", { eventKey: "water-temperature-hot" });
      expect(run(triggerEngineMonitor, s, game, engine(100.01), 121000)).toBeNull();
      expectFiresExactly(run(triggerEngineMonitor, s, game, engine(100), 122000), game, "engine", { eventKey: "water-temperature-clear", payload: { temperature: 100 }, evidenceSemanticIds: ["engine.coolant-temperature"] });
      expect(run(triggerEngineMonitor, s, game, engine(90), 123000)).toBeNull();
      expectFires(run(triggerEngineMonitor, s, game, engine(111), 124000), game, "engine", { eventKey: "water-temperature-hot", payload: { temperature: 111 } });
    });
    test(`${game} engine: silent below 120000 ms of data (119999), in pit, with stale or missing coolant, and never clears without a hot call`, () => {
      const s = createPreviousValueState();
      expect(run(triggerEngineMonitor, s, game, engine(120), 5000)).toBeNull();
      expect(run(triggerEngineMonitor, s, game, engine(120), 124999)).toBeNull();
      expect(run(triggerEngineMonitor, s, game, engine(120), 130000, { pit: true })).toBeNull();
      expect(run(triggerEngineMonitor, s, game, engine(STALE), 130000)).toBeNull();
      expect(run(triggerEngineMonitor, s, game, {}, 130000)).toBeNull();
      expect(run(triggerEngineMonitor, s, game, engine(Number.NaN), 130000)).toBeNull();
      expect(run(triggerEngineMonitor, s, game, engine(50), 131000)).toBeNull();
      expectFires(run(triggerEngineMonitor, s, game, engine(120), 132000), game, "engine", { eventKey: "water-temperature-hot" });
    });
    test(`${game} engine: the 120 s warm-up counts from the first finite coolant sample (t=5000), 119999 ms later is silent and 120000 ms later fires`, () => {
      const first = createPreviousValueState();
      run(triggerEngineMonitor, first, game, {}, 0);
      run(triggerEngineMonitor, first, game, engine(80), 5000);
      expect(run(triggerEngineMonitor, first, game, engine(120), 124999)).toBeNull();
      expectFires(run(triggerEngineMonitor, first, game, engine(120), 125000), game, "engine", { eventKey: "water-temperature-hot" });
    });
    test(`${game} engine: a pit sample still starts the warm-up clock, and a hot reading in pit is held back, not remembered`, () => {
      const s = createPreviousValueState();
      expect(run(triggerEngineMonitor, s, game, engine(120), 0, { pit: true })).toBeNull();
      expect(run(triggerEngineMonitor, s, game, engine(120), 130000, { pit: true })).toBeNull();
      expectFires(run(triggerEngineMonitor, s, game, engine(120), 131000), game, "engine", { eventKey: "water-temperature-hot" });
    });
  }
});


describe("penalties", () => {
  const code = (value: unknown): Values => ({ "race.penalty-code": value });
  const count = (value: unknown): Values => ({ "race.penalties": value });

  test("acc penalty code: arms silently, then fires a warning on a new non-zero code with previousCode and code", () => {
    const s = createPreviousValueState();
    expect(run(triggerPenalties, s, "acc", code(0), 0)).toBeNull();
    expectFiresExactly(run(triggerPenalties, s, "acc", code(5), 1000), "acc", "penalties", { eventKey: "penalty-issued", payload: { previousCode: 0, code: 5 }, evidenceSemanticIds: ["race.penalty-code"] });
    expect(run(triggerPenalties, s, "acc", code(5), 2000)).toBeNull();
    expectFires(run(triggerPenalties, s, "acc", code(21), 3000), "acc", "penalties", { payload: { previousCode: 5, code: 21 } });
    expect(run(triggerPenalties, s, "acc", code(0), 4000)).toBeNull();
    expectFires(run(triggerPenalties, s, "acc", code(1), 5000), "acc", "penalties", { payload: { previousCode: 0, code: 1 } });
  });
  test("acc penalty code: first valid sample arms even if non-zero; codes outside 0..22, fractions, stale or missing disarm and re-arm silently", () => {
    const s = createPreviousValueState();
    expect(run(triggerPenalties, s, "acc", code(7), 0)).toBeNull();
    for (const bad of [23, -1, 1.5, "x", Number.NaN, undefined, STALE]) {
      expect(run(triggerPenalties, s, "acc", code(bad), 1000)).toBeNull();
      expect(run(triggerPenalties, s, "acc", code(9), 2000)).toBeNull();
      expect(run(triggerPenalties, s, "acc", code(9), 3000)).toBeNull();
    }
    expectFires(run(triggerPenalties, s, "acc", code(10), 4000), "acc", "penalties", { payload: { previousCode: 9, code: 10 } });
    expect(run(triggerPenalties, s, "acc", {}, 5000)).toBeNull();
    expect(run(triggerPenalties, s, "acc", code(0), 6000)).toBeNull();
  });
  test("acc penalty code boundary: 22 is accepted, 23 is rejected, using the ACC code channel only (race.penalties is ignored)", () => {
    const s = createPreviousValueState();
    run(triggerPenalties, s, "acc", code(0), 0);
    expectFires(run(triggerPenalties, s, "acc", { "race.penalties": 3, ...code(22) }, 1000), "acc", "penalties", { payload: { previousCode: 0, code: 22 } });
    const t = createPreviousValueState();
    run(triggerPenalties, t, "acc", code(0), 0);
    expect(run(triggerPenalties, t, "acc", { "race.penalties": 3, ...code(23) }, 1000)).toBeNull();
    const u = createPreviousValueState();
    run(triggerPenalties, u, "acc", count(0), 0);
    expect(run(triggerPenalties, u, "acc", count(2), 1000)).toBeNull();
  });

  for (const game of GAMES.filter((g) => g !== "acc")) {
    test(`${game} penalties: fires a warning when the penalty count rises (0 to 1), silent when unchanged, lower, or after the arming sample`, () => {
      const s = createPreviousValueState();
      expect(run(triggerPenalties, s, game, count(0), 0)).toBeNull();
      expect(run(triggerPenalties, s, game, count(0), 1000)).toBeNull();
      expectFiresExactly(run(triggerPenalties, s, game, count(1), 2000), game, "penalties", { eventKey: "penalty-issued", payload: { previous: 0, count: 1 }, evidenceSemanticIds: ["race.penalties"] });
      expect(run(triggerPenalties, s, game, count(1), 3000)).toBeNull();
      expect(run(triggerPenalties, s, game, count(0), 4000)).toBeNull();
      expectFires(run(triggerPenalties, s, game, count(2), 5000), game, "penalties", { payload: { previous: 0, count: 2 } });
      expectFires(run(triggerPenalties, s, game, count(5), 6000), game, "penalties", { payload: { previous: 2, count: 5 } });
    });
    test(`${game} penalties: a count that is already non-zero at arming is silent, stale or non-finite samples are silent and the next rise is measured from them (silent once)`, () => {
      const s = createPreviousValueState();
      expect(run(triggerPenalties, s, game, count(3), 0)).toBeNull();
      expect(run(triggerPenalties, s, game, count(3), 1000)).toBeNull();
      expect(run(triggerPenalties, s, game, count(STALE), 2000)).toBeNull();
      expect(run(triggerPenalties, s, game, count(4), 3000)).toBeNull();
      expect(run(triggerPenalties, s, game, count(Number.NaN), 4000)).toBeNull();
      expect(run(triggerPenalties, s, game, count(5), 5000)).toBeNull();
      expectFires(run(triggerPenalties, s, game, count(6), 6000), game, "penalties", { payload: { previous: 5, count: 6 } });
    });
    test(`${game} penalties: ignores the ACC penalty-code channel`, () => {
      const s = createPreviousValueState();
      run(triggerPenalties, s, game, { ...code(0), ...count(0) }, 0);
      expect(run(triggerPenalties, s, game, { ...code(5), ...count(0) }, 1000)).toBeNull();
    });
  }
});

describe("flags monitor", () => {
  const status = (value: unknown, lap?: number): Values => ({ "race.flag-status": value, ...(lap === undefined ? {} : { "timing.lap-number": lap }) });
  const NON_LMU = GAMES.filter((g) => g !== "lmu");
  const evidence = ids("race.flag-status");

  for (const game of NON_LMU.filter((g) => g !== "iracing")) {
    test(`${game} flag-change: an observed change fires at once with previous and current, once per change`, () => {
      const s = createPreviousValueState();
      expect(run(triggerFlagsMonitor, s, game, status("green"), 0)).toBeNull();
      expectFiresExactly(run(triggerFlagsMonitor, s, game, status("yellow"), 1000), game, "flags", { eventKey: "flag-change", payload: { previous: "green", current: "yellow" }, evidenceSemanticIds: evidence });
      expect(run(triggerFlagsMonitor, s, game, status("yellow"), 1500)).toBeNull();
      expect(run(triggerFlagsMonitor, s, game, status("yellow"), 20000)).toBeNull();
      expectFiresExactly(run(triggerFlagsMonitor, s, game, status("green"), 21000), game, "flags", { eventKey: "flag-change", payload: { previous: "yellow", current: "green" }, evidenceSemanticIds: evidence });
    });
    test(`${game} flag-change: red and black are plain observed changes`, () => {
      for (const urgent of ["red", "black"]) {
        const s = createPreviousValueState();
        run(triggerFlagsMonitor, s, game, status("green"), 0);
        expectFires(run(triggerFlagsMonitor, s, game, status(urgent), 1000), game, "flags", { payload: { previous: "green", current: urgent } });
      }
    });
    test(`${game} flag-change: pit and formation do not hold the observation back`, () => {
      for (const blocked of [{ pit: true }, { formation: true }] as const) {
        const s = createPreviousValueState();
        run(triggerFlagsMonitor, s, game, status("green"), 0);
        expectFires(run(triggerFlagsMonitor, s, game, status("yellow"), 1000, blocked), game, "flags", { payload: { previous: "green", current: "yellow" } });
      }
    });
    test(`${game} flag-change: arming sample never fires; arming on a missing flag reports previous as "undefined" on the first flag`, () => {
      const s = createPreviousValueState();
      expect(run(triggerFlagsMonitor, s, game, status("red"), 0)).toBeNull();
      expect(run(triggerFlagsMonitor, s, game, status("red"), 1000)).toBeNull();
      const t = createPreviousValueState();
      expect(run(triggerFlagsMonitor, t, game, {}, 0)).toBeNull();
      expectFires(run(triggerFlagsMonitor, t, game, status("yellow"), 1000), game, "flags", { payload: { previous: "undefined", current: "yellow" } });
    });
    test(`${game} flag-change: a lost reading is reported once with current null, and the next reading is reported again`, () => {
      const s = createPreviousValueState();
      run(triggerFlagsMonitor, s, game, status("yellow"), 0);
      expectFires(run(triggerFlagsMonitor, s, game, {}, 1000), game, "flags", { payload: { previous: "yellow", current: null } });
      expect(run(triggerFlagsMonitor, s, game, {}, 2000)).toBeNull();
      expectFires(run(triggerFlagsMonitor, s, game, status("yellow"), 3000), game, "flags", { payload: { previous: "yellow", current: "yellow" } });
    });
    for (const mechanical of ["orange", "orange_circle", "repair"]) {
      test(`${game} flag-change: mechanical flag ${mechanical} fires once on change and the producer never reminds`, () => {
        const s = createPreviousValueState();
        run(triggerFlagsMonitor, s, game, status("green", 4), 0);
        expectFires(run(triggerFlagsMonitor, s, game, status(mechanical, 4), 1000), game, "flags", { payload: { previous: "green", current: mechanical } });
        for (const [lap, at] of [[4, 2000], [5, 3000], [5, 4000], [6, 5000]] as const) expect(run(triggerFlagsMonitor, s, game, status(mechanical, lap), at)).toBeNull();
      });
    }
    test(`${game} flag-change: no reminder for non-mechanical yellow, or when the lap number is missing`, () => {
      const s = createPreviousValueState();
      run(triggerFlagsMonitor, s, game, status("green", 4), 0);
      expectFires(run(triggerFlagsMonitor, s, game, status("yellow", 4), 1000), game, "flags", {});
      expect(run(triggerFlagsMonitor, s, game, status("yellow", 5), 3000)).toBeNull();
      const t = createPreviousValueState();
      run(triggerFlagsMonitor, t, game, status("green"), 0);
      expectFires(run(triggerFlagsMonitor, t, game, status("orange"), 1000), game, "flags", {});
      expect(run(triggerFlagsMonitor, t, game, status("orange", 9), 3000)).toBeNull();
    });
    test(`${game} flag-change: falls back to session flags - repair bit 0x00100000 reads as repair, other bits as none`, () => {
      const sf = (value: unknown): Values => ({ "session.session-flags": value });
      const s = createPreviousValueState();
      expect(run(triggerFlagsMonitor, s, game, sf(0), 0)).toBeNull();
      expectFiresExactly(run(triggerFlagsMonitor, s, game, sf(0x00100000), 1000), game, "flags", { eventKey: "flag-change", payload: { previous: "none", current: "repair" }, evidenceSemanticIds: ["session.session-flags"] });
      expect(run(triggerFlagsMonitor, s, game, sf(0x00100001), 2000)).toBeNull();
      expectFires(run(triggerFlagsMonitor, s, game, sf(0x00000001), 3000), game, "flags", { payload: { previous: "repair", current: "none" } });
    });
    test(`${game} flag-change: ignores LMU-only channels (yellow-flag-state, sector flags, primary flag)`, () => {
      const s = createPreviousValueState();
      run(triggerFlagsMonitor, s, game, status("green"), 0);
      const lmuOnly = { "race.yellow-flag-state": 7, "race.sector-flags": [1, 1, 1], "race.primary-flag": 6 };
      expectFires(run(triggerFlagsMonitor, s, game, lmuOnly, 1000), game, "flags", { payload: { previous: "green", current: null } });
      for (const ms of [2000, 5000]) expect(run(triggerFlagsMonitor, s, game, lmuOnly, ms)).toBeNull();
    });
  }

  test("iracing flag-change: reads session flag bits only, ignoring status and LMU channels", () => {
    const s = createPreviousValueState();
    const values = (flags: number): Values => ({ "session.session-flags": flags, "session.session-type": "race", "race.flag-status": "red", "race.primary-flag": 6 });
    const at = (flags: number, ms: number) => run(triggerFlagsMonitor, s, "iracing", values(flags), ms);
    expect(at(0, 0)).toBeNull();
    expect(at(0x00100000, 1000)).toMatchObject({ payload: { previous: "none", current: "repair" }, evidenceSemanticIds: ["session.session-flags"] });
    expect(at(0x00100001, 2000)).toBeNull();
    expect(at(0x00000001, 3000)).toMatchObject({ payload: { previous: "repair", current: "none" } });
    expect(at(0x10000, 4000)).toMatchObject({ payload: { previous: "none", current: "black" } });
  });

  describe("lmu", () => {
    const armedGreen = () => { const s = createPreviousValueState(); expect(run(triggerFlagsMonitor, s, "lmu", { "race.primary-flag": 0 }, 0)).toBeNull(); return s; };

    test("lmu flag-change: string yellow-flag-state 1 to 5 read as yellow", () => {
      for (const state of ["1", "2", "3", "4", "5"]) {
        expectFiresExactly(run(triggerFlagsMonitor, armedGreen(), "lmu", { "race.yellow-flag-state": state, "race.primary-flag": "0" }, 1000), "lmu", "flags", { eventKey: "flag-change", payload: { previous: "green", current: "yellow" }, evidenceSemanticIds: ["race.yellow-flag-state"] });
      }
    });
    test("lmu flag-change: yellow-flag-state 7 reads as red; state 0 and 6 are not yellow or red", () => {
      expectFiresExactly(run(triggerFlagsMonitor, armedGreen(), "lmu", { "race.yellow-flag-state": "7" }, 1000), "lmu", "flags", { eventKey: "flag-change", payload: { previous: "green", current: "red" }, evidenceSemanticIds: ["race.yellow-flag-state"] });
      for (const state of ["0", "6", "8"]) {
        const s = armedGreen();
        expect(run(triggerFlagsMonitor, s, "lmu", { "race.yellow-flag-state": state, "race.primary-flag": "0" }, 1000)).toBeNull();
        expect(run(triggerFlagsMonitor, s, "lmu", { "race.yellow-flag-state": state, "race.primary-flag": "0" }, 5000)).toBeNull();
      }
    });
    test("lmu flag-change: sector flag 1 reads as yellow, clear sentinel 11 and 0 do not", () => {
      expectFires(run(triggerFlagsMonitor, armedGreen(), "lmu", { "race.sector-flags": [1, 11, 11], "race.primary-flag": "6" }, 1000), "lmu", "flags", { payload: { current: "yellow", sector: 1 }, evidenceSemanticIds: ["race.sector-flags"] });
      expectFires(run(triggerFlagsMonitor, armedGreen(), "lmu", { "race.sector-flags": [11, 1, 11], "race.primary-flag": "6" }, 1000), "lmu", "flags", { payload: { current: "yellow", sector: 2 }, evidenceSemanticIds: ["race.sector-flags"] });
      expect(run(triggerFlagsMonitor, armedGreen(), "lmu", { "race.sector-flags": [11, 11, 11], "race.primary-flag": "0" }, 1000)).toBeNull();
      expect(run(triggerFlagsMonitor, armedGreen(), "lmu", { "race.sector-flags": [0, 0, 0], "race.primary-flag": "0" }, 1000)).toBeNull();
    });
    test("lmu flag-change: reports the active sector and announces a sector change", () => {
      const s = armedGreen();
      expectFiresExactly(run(triggerFlagsMonitor, s, "lmu", { "race.sector-flags": [11, 11, 1], "race.primary-flag": "6" }, 1000), "lmu", "flags", { eventKey: "flag-change", payload: { previous: "green", current: "yellow", sector: 3 }, evidenceSemanticIds: ["race.sector-flags"] });
      expect(run(triggerFlagsMonitor, s, "lmu", { "race.sector-flags": [11, 11, 1], "race.primary-flag": "6" }, 2000)).toBeNull();
      expectFiresExactly(run(triggerFlagsMonitor, s, "lmu", { "race.sector-flags": [11, 1, 11], "race.primary-flag": "6" }, 3000), "lmu", "flags", { eventKey: "flag-change", payload: { previous: "yellow", current: "yellow", sector: 2, clearedSector: 3 }, evidenceSemanticIds: ["race.sector-flags"] });
    });
    test("lmu flag-change: reports every active sector and announces set changes", () => {
      const s = armedGreen();
      expectFiresExactly(run(triggerFlagsMonitor, s, "lmu", { "race.sector-flags": [1, 1, 11], "race.primary-flag": "6" }, 1000), "lmu", "flags", { eventKey: "flag-change", payload: { previous: "green", current: "yellow", sectors: [1, 2] }, evidenceSemanticIds: ["race.sector-flags"] });
      expect(run(triggerFlagsMonitor, s, "lmu", { "race.sector-flags": [1, 1, 11], "race.primary-flag": "6" }, 2000)).toBeNull();
      expectFiresExactly(run(triggerFlagsMonitor, s, "lmu", { "race.sector-flags": [1, 1, 1], "race.primary-flag": "6" }, 3000), "lmu", "flags", { eventKey: "flag-change", payload: { previous: "yellow", current: "yellow", sectors: [1, 2, 3] }, evidenceSemanticIds: ["race.sector-flags"] });
      expectFiresExactly(run(triggerFlagsMonitor, s, "lmu", { "race.sector-flags": [11, 1, 11], "race.primary-flag": "6" }, 4000), "lmu", "flags", { eventKey: "flag-change", payload: { previous: "yellow", current: "yellow", sector: 2, clearedSectors: [1, 3] }, evidenceSemanticIds: ["race.sector-flags"] });
    });
    test("lmu flag-change: reports the cleared sector when one of two sectors clears", () => {
      const s = armedGreen();
      expectFiresExactly(run(triggerFlagsMonitor, s, "lmu", { "race.sector-flags": [1, 1, 11], "race.primary-flag": "6" }, 1000), "lmu", "flags", { eventKey: "flag-change", payload: { previous: "green", current: "yellow", sectors: [1, 2] }, evidenceSemanticIds: ["race.sector-flags"] });
      expectFiresExactly(run(triggerFlagsMonitor, s, "lmu", { "race.sector-flags": [11, 1, 11], "race.primary-flag": "6" }, 2000), "lmu", "flags", { eventKey: "flag-change", payload: { previous: "yellow", current: "yellow", sector: 2, clearedSector: 1 }, evidenceSemanticIds: ["race.sector-flags"] });
    });
    test("lmu flag-change: primary flag 6 reads as blue", () => {
      expectFires(run(triggerFlagsMonitor, armedGreen(), "lmu", { "race.primary-flag": 6 }, 1000), "lmu", "flags", { payload: { previous: "green", current: "blue" }, evidenceSemanticIds: ["race.primary-flag"] });
    });
    test("lmu flag-change: yellow-flag-state outranks sector flags, which outrank the primary flag", () => {
      expectFires(run(triggerFlagsMonitor, armedGreen(), "lmu", { "race.yellow-flag-state": 2, "race.sector-flags": [1, 0, 0], "race.primary-flag": 6 }, 1000), "lmu", "flags", { payload: { current: "yellow", sector: 1 }, evidenceSemanticIds: ["race.yellow-flag-state"] });
      expectFires(run(triggerFlagsMonitor, armedGreen(), "lmu", { "race.yellow-flag-state": 0, "race.sector-flags": [1, 0, 0], "race.primary-flag": 6 }, 1000), "lmu", "flags", { payload: { current: "yellow", sector: 1 }, evidenceSemanticIds: ["race.sector-flags"] });
    });
    test("lmu flag-change: pit and formation do not hold the observation back; mechanical reminder never applies to lmu colours", () => {
      for (const blocked of [{ pit: true }, { formation: true }] as const) {
        const s = armedGreen();
        expectFires(run(triggerFlagsMonitor, s, "lmu", { "race.yellow-flag-state": 2 }, 1000, blocked), "lmu", "flags", { payload: { current: "yellow" } });
        expect(run(triggerFlagsMonitor, s, "lmu", { "race.yellow-flag-state": 2, "timing.lap-number": 9 }, 2000)).toBeNull();
      }
    });
    test("lmu flag-change: ignores race.flag-status and session flags", () => {
      const s = armedGreen();
      for (const ms of [1000, 3000, 9000]) expect(run(triggerFlagsMonitor, s, "lmu", { "race.flag-status": "red", "session.session-flags": 0x00100000, "race.primary-flag": 0 }, ms)).toBeNull();
    });
  });
});

describe("overtaking aids (DRS)", () => {
  const evo = (drs: unknown, extra: Values = {}): Values => ({ "race.is-race-on": true, "session.session-type": "race", "aero.drs-active": drs, ...extra });

  test("ac-evo drs-open and drs-closed: arms silently, fires an info on each flap change, silent on repeats", () => {
    const s = createPreviousValueState();
    expect(run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(false), 0)).toBeNull();
    expect(run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(false), 1000)).toBeNull();
    expect(run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(true), 2000)).toEqual({ eventKey: "drs-open", payload: { active: true }, evidenceSemanticIds: ["aero.drs-active"] });
    expect(run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(true), 3000)).toBeNull();
    expect(run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(false), 4000)).toEqual({ eventKey: "drs-closed", payload: { active: false }, evidenceSemanticIds: ["aero.drs-active"] });
    expect(run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(true), 5000)).toMatchObject({ eventKey: "drs-open" });
  });
  test("ac-evo drs: a sample that fails a gate disarms, and the first sample after it is silent even if the flap changed", () => {
    const gates: [string, Values, Partial<RaceEventContextV1>][] = [
      ["race off", evo(true, { "race.is-race-on": false }), {}],
      ["race flag missing", evo(true, { "race.is-race-on": undefined }), {}],
      ["practice session", evo(true, { "session.session-type": "practice" }), {}],
      ["in pit", evo(true), { pit: true }],
      ["formation", evo(true), { formation: true }],
      ["caution", evo(true), { caution: true }],
      ["spectating", evo(true), { spectating: true }],
    ];
    for (const [label, values, ctx] of gates) {
      const s = createPreviousValueState();
      run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(false), 0);
      expect(run(triggerOvertakingAidsMonitor, s, "ac-evo", values, 1000, ctx)).toBeNull();
      expect(run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(true), 2000)).toBeNull();
      expect(run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(false), 3000)).toMatchObject({ eventKey: "drs-closed" });
      void label;
    }
  });
  test("ac-evo drs: non-boolean or stale flap state disarms and the next boolean re-arms silently", () => {
    const s = createPreviousValueState();
    run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(false), 0);
    for (const bad of [1, "true", undefined, STALE]) {
      expect(run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(bad), 1000)).toBeNull();
      expect(run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(true), 2000)).toBeNull();
      expect(run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(false), 3000)).toMatchObject({ eventKey: "drs-closed" });
      expect(run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(true), 4000)).toMatchObject({ eventKey: "drs-open" });
    }
  });
  for (const game of GAMES.filter((g) => g !== "ac-evo")) {
    test(`${game} drs: never fires, the DRS monitor is limited to ac-evo`, () => {
      const s = createPreviousValueState();
      for (const [ms, drs] of [[0, false], [1000, true], [2000, false], [3000, true]] as const) expect(run(triggerOvertakingAidsMonitor, s, game, evo(drs), ms)).toBeNull();
    });
  }
});

describe("conditions monitor (rain)", () => {
  type Case = { id: string; clear: unknown; light: unknown; heavy: unknown; lightPayload: number; heavyPayload: number };
  const perGame = (game: Game): Case => game === "f1-2025"
    ? { id: "weather.weather-type", clear: "2", light: "3", heavy: "4", lightPayload: 3, heavyPayload: 4 }
    : game === "acc"
      ? { id: "weather.rain-intensity-code", clear: 0, light: 2, heavy: 3, lightPayload: 2, heavyPayload: 3 }
      : game === "iracing"
      ? { id: "weather.rain-percent", clear: 0, light: 2, heavy: 50, lightPayload: 2, heavyPayload: 50 }
      : { id: "weather.rain-intensity", clear: 0, light: 0.49, heavy: 0.5, lightPayload: 0.49, heavyPayload: 0.5 };

  for (const game of GAMES) {
    const c = perGame(game);
    const at = (value: unknown): Values => ({ [c.id]: value });
    test(`${game} rain-changed: fires an info on clear to light to heavy to clear, with intensity and bucket, 10000 ms apart`, () => {
      const s = createPreviousValueState();
      expect(run(triggerConditionsMonitor, s, game, at(c.clear), 0)).toBeNull();
      expectFiresExactly(run(triggerConditionsMonitor, s, game, at(c.light), 10000), game, "rain", { eventKey: "rain-changed", payload: { intensity: c.lightPayload, bucket: "light" }, evidenceSemanticIds: ids(c.id) });
      expectFiresExactly(run(triggerConditionsMonitor, s, game, at(c.heavy), 20000), game, "rain", { eventKey: "rain-changed", payload: { intensity: c.heavyPayload, bucket: "heavy" }, evidenceSemanticIds: ids(c.id) });
      expect(run(triggerConditionsMonitor, s, game, at(c.heavy), 30000)).toBeNull();
      expectFires(run(triggerConditionsMonitor, s, game, at(c.clear), 40000), game, "rain", { payload: { bucket: "clear" } });
    });
    test(`${game} rain-changed: samples only every 10000 ms - a change at 9999 ms is skipped, at 10000 ms it fires`, () => {
      const s = createPreviousValueState();
      run(triggerConditionsMonitor, s, game, at(c.clear), 0);
      expect(run(triggerConditionsMonitor, s, game, at(c.heavy), 9999), `${game} early`).toBeNull();
      expectFires(run(triggerConditionsMonitor, s, game, at(c.heavy), 10000), game, "rain", { payload: { bucket: "heavy" } });
      expect(run(triggerConditionsMonitor, s, game, at(c.clear), 19999)).toBeNull();
      expectFires(run(triggerConditionsMonitor, s, game, at(c.clear), 20000), game, "rain", { payload: { bucket: "clear" } });
    });
    test(`${game} rain-changed: the first valid sample, an unchanged bucket, and stale or missing readings stay silent without resetting the 10 s clock`, () => {
      const s = createPreviousValueState();
      expect(run(triggerConditionsMonitor, s, game, {}, 0)).toBeNull();
      expect(run(triggerConditionsMonitor, s, game, at(STALE), 1000)).toBeNull();
      expect(run(triggerConditionsMonitor, s, game, at(c.clear), 2000)).toBeNull();
      expect(run(triggerConditionsMonitor, s, game, at(c.heavy), 11999)).toBeNull();
      expectFires(run(triggerConditionsMonitor, s, game, at(c.heavy), 12000), game, "rain", { payload: { bucket: "heavy" } });
    });
    test(`${game} rain-changed: reads only its own rain channel`, () => {
      const others = ["weather.weather-type", "weather.rain-intensity-code", "weather.rain-intensity", "weather.rain-percent"].filter((id) => id !== c.id);
      const s = createPreviousValueState();
      run(triggerConditionsMonitor, s, game, at(c.clear), 0);
      const foreign = Object.fromEntries(others.map((id) => [id, id === "weather.weather-type" ? "5" : 5]));
      expect(run(triggerConditionsMonitor, s, game, foreign, 10000)).toBeNull();
    });
  }

  test("f1-2025 weather-type buckets: 0, 1, 2 clear; 3 light; 4, 5 heavy; numbers, 6 and text are invalid and skipped", () => {
    const bucketOf = (value: unknown): string | null => {
      const s = createPreviousValueState();
      run(triggerConditionsMonitor, s, "f1-2025", { "weather.weather-type": "0" }, 0);
      const out = run(triggerConditionsMonitor, s, "f1-2025", { "weather.weather-type": value }, 10000);
      return (draftOf(out)?.payload.bucket as string | undefined) ?? null;
    };
    expect(["0", "1", "2", "3", "4", "5", "6", "x", 3, "03", "", null].map(bucketOf)).toEqual([null, null, null, "light", "heavy", "heavy", null, null, null, null, null, null]);
    const s = createPreviousValueState();
    run(triggerConditionsMonitor, s, "f1-2025", { "weather.weather-type": "3" }, 0);
    expectFires(run(triggerConditionsMonitor, s, "f1-2025", { "weather.weather-type": "2" }, 10000), "f1-2025", "rain", { payload: { intensity: 2, bucket: "clear" } });
    expectFires(run(triggerConditionsMonitor, s, "f1-2025", { "weather.weather-type": "5" }, 20000), "f1-2025", "rain", { payload: { intensity: 5, bucket: "heavy" } });
  });
  test("acc rain code buckets: 0 clear, 1 and 2 light, 3 to 5 heavy; fractions, below 0, above 5 and non-numeric text are invalid and skipped", () => {
    const bucketOf = (value: unknown): string | null => {
      const s = createPreviousValueState();
      run(triggerConditionsMonitor, s, "acc", { "weather.rain-intensity-code": 0 }, 0);
      const out = run(triggerConditionsMonitor, s, "acc", { "weather.rain-intensity-code": value }, 10000);
      return (draftOf(out)?.payload.bucket as string | undefined) ?? null;
    };
    expect([0, 1, 2, 3, 4, 5, 6, -1, 1.5, "2", "x", Number.NaN].map(bucketOf)).toEqual([null, "light", "light", "heavy", "heavy", "heavy", null, null, null, "light", null, null]);
  });
  for (const game of GAMES.filter((g) => g !== "f1-2025" && g !== "acc" && g !== "iracing")) {
    test(`${game} rain intensity buckets: at or below 0 clear, 0.01 to 0.49 light, 0.5 and above heavy, non-finite skipped`, () => {
      const bucketOf = (value: unknown): string | null => {
        const s = createPreviousValueState();
        run(triggerConditionsMonitor, s, game, { "weather.rain-intensity": 0 }, 0);
        const out = run(triggerConditionsMonitor, s, game, { "weather.rain-intensity": value }, 10000);
        return (draftOf(out)?.payload.bucket as string | undefined) ?? null;
      };
      const buckets = [null, null, "light", "light", "heavy", "heavy", null, null, null];
      expect([0, -0.2, 0.01, 0.49, 0.5, 1, Number.NaN, Number.POSITIVE_INFINITY, "0.7"].map(bucketOf)).toEqual(NO_DATA.rain.includes(game) ? buckets.map(() => null) : buckets);
    });
  }
});
