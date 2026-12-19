import { describe, expect, test } from "bun:test";
import damageCallouts from "@raceiq/live-engineer-core/contracts/damage-callouts.json";
import { createPreviousValueState } from "@raceiq/live-engineer-core/race-engineer-triggers/common";
import type { RaceEngineerTriggerContextV1, RaceEngineerTriggerDraftV1, RaceEngineerTriggerFunction, RaceEngineerTriggerInputV1, RaceEngineerTriggerResultV1 } from "@raceiq/live-engineer-core/race-engineer-triggers/contracts";
import type { PreviousValueState } from "@raceiq/live-engineer-core/race-engineer-triggers/common";
import { triggerDamageReporting, triggerEngineMonitor, triggerTyreMonitor } from "@raceiq/live-engineer-core/race-engineer-triggers/player/car-health-triggers";
import { triggerConditionsMonitor } from "@raceiq/live-engineer-core/race-engineer-triggers/player/conditions-triggers";
import { RaceEngineerTriggerFrame } from "../../src/race-engineer-triggers/frame";
import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { triggerFlagsMonitor, triggerOvertakingAidsMonitor, triggerPenalties } from "@raceiq/live-engineer-core/race-engineer-triggers/player/race-control-triggers";

const GAMES = ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu", "ams2", "gt7"] as const;
type Game = (typeof GAMES)[number];
type Values = Record<string, unknown>;
const STALE = Symbol("stale");

const resolved = (semanticId: string, value: unknown): ResolvedValue<unknown> => ({ semanticId, value: value === STALE ? null : value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: value === STALE ? "stale" : "fresh", confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 }, provenance: {} as ResolvedValue<unknown>["provenance"], schemaVersion: "test", limitations: [] });
const buildFrame = (simulator: Game, values: Values): RaceEngineerTriggerFrame => {
  const entries = Object.entries(values);
  const source: LiveResolvedSemanticFrame = { simulator, sessionId: 1, streamId: "fixtures", sequence: 0, observedAt: { domain: "wall-clock", milliseconds: 0 }, ids: entries.map(([id]) => id), values: entries.map(([id, value]) => resolved(id, value)) };
  return new RaceEngineerTriggerFrame(source);
};

const makeInput = (simulator: Game, values: Values, ms: number, context: Partial<RaceEngineerTriggerContextV1> = {}): RaceEngineerTriggerInputV1 => ({
  frame: buildFrame(simulator, values),
  context: { simulator, sessionActive: true, formation: false, caution: false, pit: false, spectating: false, ...context },
  sessionTimeMs: ms,
});
const run = (trigger: RaceEngineerTriggerFunction<PreviousValueState>, state: PreviousValueState, simulator: Game, values: Values, ms: number, context: Partial<RaceEngineerTriggerContextV1> = {}) =>
  trigger(makeInput(simulator, values, ms, context), state);

const ids = (...values: string[]): TelemetryVariableId[] => values as TelemetryVariableId[];
const draftOf = (result: RaceEngineerTriggerResultV1): RaceEngineerTriggerDraftV1 | null => (result === null || Array.isArray(result) ? null : (result as RaceEngineerTriggerDraftV1));
const SURFACE_GAMES: readonly Game[] = ["fm-2023", "lmu", "ams2"];
const CORE_GAMES = GAMES.filter((game) => !SURFACE_GAMES.includes(game));

const NO_DATA: Record<"tyre" | "engine" | "penalties" | "flags" | "rain", readonly Game[]> = {
  tyre: ["iracing", "gt7"],
  engine: ["fm-2023", "f1-2025", "lmu", "ams2", "gt7"],
  penalties: ["fm-2023", "ac-evo", "iracing", "lmu", "ams2", "gt7"],
  flags: ["fm-2023", "ams2", "gt7"],
  rain: ["fm-2023", "ac-evo", "iracing", "ams2", "gt7"],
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
    if (sector !== undefined) values["timing.sector.current-index"] = sector;
    return values;
  };

  for (const game of CORE_GAMES) {
    const arm = (temp = 85) => { const s = createPreviousValueState(); expect(run(triggerTyreMonitor, s, game, tyreValues(game, 1, 2, temp), 0)).toBeNull(); return s; };
    const evidence = ids("timing.lap-number", "timing.sector.current-index", "tire.temperature.core");

    test(`${game} tyres-cold: fires a warning at core average 70 on sector 2 two laps after arming, silent at 70.01`, () => {
      expectFiresExactly(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, 2, 70), 1000), game, "tyre", { eventKey: "tyres-cold", severity: "warning", payload: { lap: 3, temperature: 70, sector: 2 }, evidenceSemanticIds: evidence });
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, 2, 70.01), 1000)).toBeNull();
    });
    test(`${game} tyres-hot: fires a warning at core average 100, silent at 99.99`, () => {
      expectFiresExactly(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, 2, 100), 1000), game, "tyre", { eventKey: "tyres-hot", severity: "warning", payload: { lap: 3, temperature: 100, sector: 2 }, evidenceSemanticIds: evidence });
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, 2, 99.99), 1000)).toBeNull();
    });
    test(`${game} tyres-cooking: fires a critical at core average 180, silent (still hot) at 179.99 after hot`, () => {
      expectFiresExactly(run(triggerTyreMonitor, arm(), game, tyreValues(game, 3, 2, 180), 1000), game, "tyre", { eventKey: "tyres-cooking", severity: "critical", payload: { lap: 3, temperature: 180, sector: 2 }, evidenceSemanticIds: evidence });
      const s = arm(120);
      expect(run(triggerTyreMonitor, s, game, tyreValues(game, 3, 2, 179.99), 1000)).toBeNull();
      expectFires(run(triggerTyreMonitor, s, game, tyreValues(game, 3, 2, 180), 2000), game, "tyre", { eventKey: "tyres-cooking" });
    });
    test(`${game} tyres: silent one lap after arming (needs 2 laps), outside sector 2, in pit, or without sector`, () => {
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 2, 2, 60), 1000)).toBeNull();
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
      expectFires(run(triggerTyreMonitor, s, game, tyreValues(game, 4, 2, 110), 4000), game, "tyre", { eventKey: "tyres-hot", payload: { lap: 4, temperature: 110, sector: 2 } });
      expectFires(run(triggerTyreMonitor, s, game, tyreValues(game, 4, 2, 190), 5000), game, "tyre", { eventKey: "tyres-cooking", severity: "critical" });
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
      expect(run(triggerTyreMonitor, s, game, tyreValues(game, 9, 2, 60), 1000)).toBeNull();
    });
  }

  for (const game of SURFACE_GAMES) {
    const arm = (temp = 85, lap = 1) => { const s = createPreviousValueState(); expect(run(triggerTyreMonitor, s, game, tyreValues(game, lap, 2, temp), 0)).toBeNull(); return s; };
    const evidence = ids("timing.lap-number", "tire.temperature.surface.representative");
    test(`${game} tyres-cold: fires a warning at surface average 70 on the next lap, silent at 70.01`, () => {
      expectFiresExactly(run(triggerTyreMonitor, arm(), game, tyreValues(game, 2, 0, 70), 1000), game, "tyre", { eventKey: "tyres-cold", severity: "warning", payload: { lap: 2, temperature: 70 }, evidenceSemanticIds: evidence });
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 2, 0, 70.01), 1000)).toBeNull();
    });
    test(`${game} tyres-hot: fires an info at surface average 100 on the next lap, silent at 99.99`, () => {
      expectFiresExactly(run(triggerTyreMonitor, arm(), game, tyreValues(game, 2, 0, 100), 1000), game, "tyre", { eventKey: "tyres-hot", severity: "info", payload: { lap: 2, temperature: 100 }, evidenceSemanticIds: evidence });
      expect(run(triggerTyreMonitor, arm(), game, tyreValues(game, 2, 0, 99.99), 1000)).toBeNull();
    });
    test(`${game} tyres-cooking: fires a warning at surface average 180 on the next lap, silent at 179.99 after hot`, () => {
      expectFiresExactly(run(triggerTyreMonitor, arm(), game, tyreValues(game, 2, 0, 180), 1000), game, "tyre", { eventKey: "tyres-cooking", severity: "warning", payload: { lap: 2, temperature: 180 }, evidenceSemanticIds: evidence });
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
      expectFires(run(triggerTyreMonitor, s, game, tyreValues(game, 4, 0, 110), 4000), game, "tyre", { eventKey: "tyres-hot", severity: "info", payload: { lap: 4, temperature: 110 } });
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
      expectFiresExactly(run(triggerEngineMonitor, s, game, engine(110), 121000), game, "engine", { eventKey: "water-temperature-hot", severity: "critical", payload: { temperature: 110 }, evidenceSemanticIds: ["engine.coolant-temperature"] });
      expect(run(triggerEngineMonitor, s, game, engine(130), 122000)).toBeNull();
    });
    test(`${game} water-temperature-clear: fires an info at coolant 100 after a hot call, silent at 100.01, and re-arms for the next hot call`, () => {
      const s = createPreviousValueState();
      run(triggerEngineMonitor, s, game, engine(90), 0);
      expectFires(run(triggerEngineMonitor, s, game, engine(115), 120000), game, "engine", { eventKey: "water-temperature-hot" });
      expect(run(triggerEngineMonitor, s, game, engine(100.01), 121000)).toBeNull();
      expectFiresExactly(run(triggerEngineMonitor, s, game, engine(100), 122000), game, "engine", { eventKey: "water-temperature-clear", severity: "info", payload: { temperature: 100 }, evidenceSemanticIds: ["engine.coolant-temperature"] });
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

type Signal = { component: string; simulators: string[]; semanticId: string; kind: string; index?: number; mask?: number; critical?: boolean; part: string };
const SIGNALS = damageCallouts as Signal[];

const FIRE: Record<string, { raw: unknown; level: number; value: (s: Signal) => number }> = {
  percentage: { raw: 5.01, level: 1, value: () => 5.01 },
  flag: { raw: true, level: 1, value: () => 1 },
  bodywork: { raw: 0.06, level: 1, value: () => 0.06 },
  bitfield: { raw: -1, level: 1, value: (s) => s.mask! },
  repair: { raw: 30, level: 1, value: () => 30 },
};
const QUIET: Record<string, unknown> = { percentage: 5, flag: false, bodywork: 0.05, bitfield: 0, repair: 0 };
const rawFor = (signal: Signal, level: "fire" | "quiet"): unknown => level === "quiet" ? QUIET[signal.kind] : signal.kind === "bitfield" ? signal.mask : FIRE[signal.kind]!.raw;
const valuesFor = (signal: Signal, raw: unknown): Values => {
  if (signal.index === undefined) return { [signal.semanticId]: raw };
  const array: unknown[] = signal.kind === "flag" ? [false, false, false, false] : [0, 0, 0, 0];
  array[signal.index] = raw;
  return { [signal.semanticId]: array };
};
const damage = (game: Game, values: Values, ms: number, state: PreviousValueState) => run(triggerDamageReporting, state, game, values, ms);
const expected = (signal: Signal) => ({
  eventKey: "damage-reported",
  severity: signal.critical ? "critical" as const : "warning" as const,
  payload: { component: signal.component, level: FIRE[signal.kind]!.level, value: FIRE[signal.kind]!.value(signal) },
  evidenceSemanticIds: ids(signal.semanticId),
});

const signalTestTitle = (signal: Signal, game: Game, listed: boolean): string => {
  if (!listed) return `${game} damage ${signal.component}: stays silent because ${game} does not list this signal (${signal.semanticId})`;
  const rule = `${signal.kind}${signal.mask ? ` bit ${signal.mask}` : ""}`;
  const threshold = signal.kind === "percentage" ? "5.01% (level 1)" : `${rule} set`;
  return `${game} damage ${signal.component}: reports ${signal.critical ? "critical" : "warning"} once after ${threshold} held 3000 ms, silent at 2999 ms and on repeat`;
};
const expectListedSignalFiresOnce = (signal: Signal, game: Game): void => {
  const state = createPreviousValueState();
  const fire = valuesFor(signal, rawFor(signal, "fire"));
  expect(damage(game, fire, 0, state)).toBeNull();
  expect(damage(game, fire, 2999, state)).toBeNull();
  expect(damage(game, fire, 3000, state)).toEqual(expected(signal));
  expect(damage(game, fire, 3001, state)).toBeNull();
  expect(damage(game, fire, 60000, state)).toBeNull();
};
const expectSilentFor = (game: Game, values: Values): void => {
  const state = createPreviousValueState();
  for (const ms of [0, 3000, 60000]) expect(damage(game, values, ms, state)).toBeNull();
};
const registerSignalTests = (signal: Signal, game: Game): void => {
  const listed = signal.simulators.includes(game);
  test(signalTestTitle(signal, game, listed), () => {
    if (listed) expectListedSignalFiresOnce(signal, game);
    else expectSilentFor(game, valuesFor(signal, rawFor(signal, "fire")));
  });
  if (!listed) return;
  test(`${game} damage ${signal.component}: stays silent at the quiet value (${JSON.stringify(QUIET[signal.kind])}) for 60 s`, () => {
    expectSilentFor(game, valuesFor(signal, QUIET[signal.kind]));
  });
};

describe("damage reporting", () => {
  test("registry lists 8 games' worth of signals: f1-2025 20, acc 5, ac-evo 8, iracing 7, lmu 8, ams2 10, fm-2023 0, gt7 0", () => {
    const count = (game: string) => SIGNALS.filter((signal) => signal.simulators.includes(game)).length;
    expect(Object.fromEntries(GAMES.map((game) => [game, count(game)]))).toEqual({ "fm-2023": 0, "f1-2025": 20, acc: 5, "ac-evo": 8, iracing: 7, lmu: 8, ams2: 10, gt7: 0 });
  });

  for (const signal of SIGNALS) {
    for (const game of GAMES) registerSignalTests(signal, game);
  }

  test("f1-2025 percentage levels: 5 silent, 5.01 level 1, 29.99 level 1, 30 level 2, 59.99 level 2, 60 level 3, 100 level 3, above 100 invalid", () => {
    const wing = (value: unknown): Values => ({ "damage.rear-wing-damage": value });
    const levelOf = (value: unknown): number | null => {
      const s = createPreviousValueState();
      damage("f1-2025", wing(value), 0, s);
      const out = damage("f1-2025", wing(value), 3000, s);
      return ((draftOf(out)?.payload.level as number | undefined) ?? null);
    };
    expect([5, 5.01, 29.99, 30, 59.99, 60, 100, 100.01, -1, Number.NaN, "40", null].map(levelOf)).toEqual([null, 1, 1, 2, 2, 3, 3, null, null, null, null, null]);
  });

  test("acc bodywork levels: 0.05 silent, 0.06 fires level 1, negative and non-numeric silent", () => {
    const body = (value: unknown): Values => ({ "damage.car-damage-front": value });
    const fires = (value: unknown): boolean => {
      const s = createPreviousValueState();
      damage("acc", body(value), 0, s);
      return damage("acc", body(value), 3000, s) !== null;
    };
    expect([0.05, 0.06, 1, -0.5, "0.5", Number.NaN].map(fires)).toEqual([false, true, true, false, false, false]);
  });

  test("iracing engine-warnings bitfield: unmapped bit 16 and out-of-range or fractional values are silent", () => {
    const warn = (value: unknown): unknown => { const s = createPreviousValueState(); damage("iracing", { "engine.engine-warnings": value }, 0, s); return damage("iracing", { "engine.engine-warnings": value }, 3000, s); };
    expect([0, 16, 4294967296, 1.5, -1].map(warn)).toEqual([null, null, null, null, null]);
    expect(warn(1)).toMatchObject({ payload: { component: "coolant-warning", level: 1, value: 1 } });
    expect(warn(4294967295)).not.toBeNull();
  });

  test("flag damage accepts true or 1 as set and false or 0 as clear, other values are invalid (silent)", () => {
    const drs = (value: unknown): unknown => { const s = createPreviousValueState(); damage("f1-2025", { "damage.drs-fault": value }, 0, s); return damage("f1-2025", { "damage.drs-fault": value }, 3000, s); };
    expect(drs(true)).toMatchObject({ payload: { component: "drs-fault", level: 1, value: 1 } });
    expect(drs(1)).toMatchObject({ payload: { component: "drs-fault", level: 1, value: 1 } });
    expect([drs(false), drs(0), drs(2), drs("1")]).toEqual([null, null, null, null]);
  });

  test("f1-2025 damage: debounce restarts when the level changes before 3000 ms", () => {
    const s = createPreviousValueState();
    expect(damage("f1-2025", { "damage.rear-wing-damage": 10 }, 0, s)).toBeNull();
    expect(damage("f1-2025", { "damage.rear-wing-damage": 40 }, 2000, s)).toBeNull();
    expect(damage("f1-2025", { "damage.rear-wing-damage": 40 }, 4999, s)).toBeNull();
    expect(damage("f1-2025", { "damage.rear-wing-damage": 40 }, 5000, s)).toMatchObject({ payload: { component: "rear-wing", level: 2, value: 40 } });
  });

  test("f1-2025 rear-wing: fires once per level, escalates to level 3 after 3000 ms, never reports a lower level, re-arms after repair to 0", () => {
    const s = createPreviousValueState();
    const wing = (value: unknown): Values => ({ "damage.rear-wing-damage": value });
    damage("f1-2025", wing(10), 0, s);
    expect(damage("f1-2025", wing(10), 3000, s)).toMatchObject({ payload: { level: 1, value: 10 } });
    expect(damage("f1-2025", wing(70), 4000, s)).toBeNull();
    expect(damage("f1-2025", wing(70), 7000, s)).toMatchObject({ payload: { level: 3, value: 70 } });
    expect(damage("f1-2025", wing(10), 8000, s)).toBeNull();
    expect(damage("f1-2025", wing(10), 20000, s)).toBeNull();
    expect(damage("f1-2025", wing(0), 21000, s)).toBeNull();
    expect(damage("f1-2025", wing(10), 22000, s)).toBeNull();
    expect(damage("f1-2025", wing(10), 25000, s)).toMatchObject({ payload: { level: 1, value: 10 } });
  });

  test("f1-2025 stale or missing channel clears the pending debounce but keeps the reported level, so no repeat after the channel returns", () => {
    const s = createPreviousValueState();
    const wing = (value: unknown): Values => ({ "damage.rear-wing-damage": value });
    damage("f1-2025", wing(40), 0, s);
    expect(damage("f1-2025", wing(40), 3000, s)).toMatchObject({ payload: { level: 2 } });
    expect(damage("f1-2025", wing(STALE), 4000, s)).toBeNull();
    expect(damage("f1-2025", wing(40), 5000, s)).toBeNull();
    expect(damage("f1-2025", wing(40), 9000, s)).toBeNull();
    expect(damage("f1-2025", {}, 10000, s)).toBeNull();
    damage("f1-2025", wing(70), 11000, s);
    expect(damage("f1-2025", wing(STALE), 12000, s)).toBeNull();
    expect(damage("f1-2025", wing(70), 13000, s)).toBeNull();
    expect(damage("f1-2025", wing(70), 16000, s)).toMatchObject({ payload: { level: 3 } });
  });

  test("f1-2025 simultaneous damage is announced worst level first, one per sample, without repeating", () => {
    const s = createPreviousValueState();
    const d = { "damage.front-left-wing-damage": 20, "damage.front-right-wing-damage": 40, "damage.diffuser-damage": 80 };
    expect(damage("f1-2025", d, 0, s)).toBeNull();
    expect(damage("f1-2025", d, 2999, s)).toBeNull();
    expect(damage("f1-2025", d, 3000, s)).toMatchObject({ payload: { component: "diffuser", level: 3, value: 80 } });
    expect(damage("f1-2025", d, 3010, s)).toMatchObject({ payload: { component: "front-right-wing", level: 2, value: 40 } });
    expect(damage("f1-2025", d, 3020, s)).toMatchObject({ payload: { component: "front-left-wing", level: 1, value: 20 } });
    expect(damage("f1-2025", d, 4000, s)).toBeNull();
  });

  test("f1-2025 equal-level percentage damage picks the larger raw percentage first (35 before 32)", () => {
    const s = createPreviousValueState();
    const d = { "damage.floor-damage": 32, "damage.sidepod-damage": 35 };
    damage("f1-2025", d, 0, s);
    expect(damage("f1-2025", d, 3000, s)).toMatchObject({ payload: { component: "sidepod", level: 2, value: 35 } });
    expect(damage("f1-2025", d, 3001, s)).toMatchObject({ payload: { component: "floor", level: 2, value: 32 } });
  });

  test("f1-2025 critical engine failure outranks a worse non-critical level, and engine damage is dropped once the engine is blown or seized", () => {
    const s = createPreviousValueState();
    const d = { "damage.diffuser-damage": 90, "engine.engine-blown": true, "damage.engine-damage": 90 };
    damage("f1-2025", d, 0, s);
    expect(damage("f1-2025", d, 3000, s)).toMatchObject({ severity: "critical", payload: { component: "engine-blown", level: 1, value: 1 } });
    expect(damage("f1-2025", d, 3001, s)).toMatchObject({ payload: { component: "diffuser", level: 3 } });
    expect(damage("f1-2025", d, 3002, s)).toBeNull();
    expect(damage("f1-2025", d, 60000, s)).toBeNull();
    const seized = createPreviousValueState();
    const e = { "engine.engine-seized": 1, "damage.engine-damage": 90 };
    damage("f1-2025", e, 0, seized);
    expect(damage("f1-2025", e, 3000, seized)).toMatchObject({ payload: { component: "engine-seized" } });
    expect(damage("f1-2025", e, 6000, seized)).toBeNull();
    const plain = createPreviousValueState();
    damage("f1-2025", { "damage.engine-damage": 90 }, 0, plain);
    expect(damage("f1-2025", { "damage.engine-damage": 90 }, 3000, plain)).toMatchObject({ payload: { component: "engine", level: 3, value: 90 } });
  });

  test("f1-2025 per-corner tyre and brake damage read the four-element array by index; arrays of other lengths are ignored", () => {
    const s = createPreviousValueState();
    const d = { "damage.tyres-damage": [0, 0, 45, 0], "damage.brakes-damage": [0, 0, 0, 65] };
    damage("f1-2025", d, 0, s);
    expect(damage("f1-2025", d, 3000, s)).toMatchObject({ payload: { component: "rear-right-brake", level: 3, value: 65 } });
    expect(damage("f1-2025", d, 3001, s)).toMatchObject({ payload: { component: "rear-left-tyre", level: 2, value: 45 } });
    const short = createPreviousValueState();
    const bad = { "damage.tyres-damage": [45, 45, 45] };
    damage("f1-2025", bad, 0, short);
    expect(damage("f1-2025", bad, 10000, short)).toBeNull();
  });

  test("ac-evo bodywork is absorbed silently while suspension is damaged, and stays unannounced until repaired and damaged again", () => {
    const s = createPreviousValueState();
    const d = { "damage.car-damage-front": 0.5, "damage.suspension-damage": [40, 0, 0, 0] };
    damage("ac-evo", d, 0, s);
    expect(damage("ac-evo", d, 3000, s)).toMatchObject({ payload: { component: "front-left-suspension", level: 2, value: 40 } });
    expect(damage("ac-evo", d, 3001, s)).toBeNull();
    const bodyOnly = { "damage.car-damage-front": 0.5, "damage.suspension-damage": [0, 0, 0, 0] };
    expect(damage("ac-evo", bodyOnly, 4000, s)).toBeNull();
    expect(damage("ac-evo", bodyOnly, 8000, s)).toBeNull();
    expect(damage("ac-evo", { "damage.car-damage-front": 0, "damage.suspension-damage": [0, 0, 0, 0] }, 9000, s)).toBeNull();
    expect(damage("ac-evo", bodyOnly, 10000, s)).toBeNull();
    expect(damage("ac-evo", bodyOnly, 13000, s)).toMatchObject({ payload: { component: "front-bodywork", level: 1, value: 0.5 } });
  });

  test("acc bodywork: four panels plus centre are announced independently, and ac-evo has no centre panel", () => {
    const s = createPreviousValueState();
    const d = { "damage.car-damage-front": 0.5, "damage.car-damage-rear": 0.5, "damage.car-damage-left": 0.5, "damage.car-damage-right": 0.5, "damage.car-damage-centre": 0.5 };
    damage("acc", d, 0, s);
    const out = [3000, 3001, 3002, 3003, 3004, 3005].map((ms) => { const r = damage("acc", d, ms, s); return draftOf(r)?.payload.component ?? null; });
    expect(out).toEqual(["front-bodywork", "rear-bodywork", "left-bodywork", "right-bodywork", "bodywork", null]);
    const evo = createPreviousValueState();
    damage("ac-evo", { "damage.car-damage-centre": 0.5 }, 0, evo);
    expect(damage("ac-evo", { "damage.car-damage-centre": 0.5 }, 3000, evo)).toBeNull();
  });

  test("lmu wheel detached outranks and suppresses the flat-tyre call for the same corner; the other corner's flat tyre still reports", () => {
    const s = createPreviousValueState();
    const d = { "tires.wheel-flat": [true, true, false, false], "tires.wheel-detached": [true, false, false, false] };
    damage("lmu", d, 0, s);
    expect(damage("lmu", d, 3000, s)).toEqual({ eventKey: "damage-reported", severity: "critical", payload: { component: "front-left-wheel-detached", level: 1, value: 1 }, evidenceSemanticIds: ["tires.wheel-detached"] });
    expect(damage("lmu", d, 3001, s)).toMatchObject({ payload: { component: "front-right-tyre-flat" } });
    expect(damage("lmu", d, 3002, s)).toBeNull();
    expect(damage("lmu", d, 60000, s)).toBeNull();
  });

  test("lmu flat tyre re-arms after the flag clears and reports again", () => {
    const s = createPreviousValueState();
    const flat = { "tires.wheel-flat": [false, false, true, false] };
    damage("lmu", flat, 0, s);
    expect(damage("lmu", flat, 3000, s)).toMatchObject({ payload: { component: "rear-left-tyre-flat" } });
    expect(damage("lmu", { "tires.wheel-flat": [false, false, false, false] }, 4000, s)).toBeNull();
    damage("lmu", flat, 5000, s);
    expect(damage("lmu", flat, 8000, s)).toMatchObject({ payload: { component: "rear-left-tyre-flat" } });
  });

  test("iracing repair timers report each timer once while above 0 and reset when the timer hits 0", () => {
    const s = createPreviousValueState();
    const d = { "race.pit-service.mandatory-repair-time-remaining": 45, "race.pit-service.optional-repair-time-remaining": 20 };
    damage("iracing", d, 0, s);
    const first = damage("iracing", d, 3000, s);
    const second = damage("iracing", d, 3001, s);
    expect([first, second].map((r) => draftOf(r)?.payload.component).sort()).toEqual(["optional-repairs", "required-repairs"]);
    expect(damage("iracing", d, 4000, s)).toBeNull();
  });

  test("ams2 percentage damage across aero, engine, suspension and brake announces worst level first (aero 3, brake 3, engine 2, suspension 1)", () => {
    const s = createPreviousValueState();
    const d = { "damage.aero-damage": 65, "damage.engine-damage": 35, "damage.suspension-damage": [0, 10, 0, 0], "damage.brakes-damage": [0, 0, 0, 40] };
    damage("ams2", d, 0, s);
    const seen: string[] = [];
    for (let i = 0; i < 6; i += 1) { const r = damage("ams2", d, 3000 + i, s) as { payload: { component: string } } | null; if (r) seen.push(r.payload.component); }
    expect(seen).toEqual(["aero", "rear-right-brake", "engine", "front-right-suspension"]);
  });

  test("fm-2023 and gt7 never report damage, even with every damage channel set", () => {
    for (const game of ["fm-2023", "gt7"] as const) {
      const s = createPreviousValueState();
      const all = Object.fromEntries(SIGNALS.map((signal) => [signal.semanticId, [90, 90, 90, 90]]));
      for (const ms of [0, 3000, 60000]) expect(damage(game, all, ms, s)).toBeNull();
    }
  });
});

describe("penalties", () => {
  const code = (value: unknown): Values => ({ "race.penalty-code": value });
  const count = (value: unknown): Values => ({ "race.penalties": value });

  test("acc penalty code: arms silently, then fires a warning on a new non-zero code with previousCode and code", () => {
    const s = createPreviousValueState();
    expect(run(triggerPenalties, s, "acc", code(0), 0)).toBeNull();
    expectFiresExactly(run(triggerPenalties, s, "acc", code(5), 1000), "acc", "penalties", { eventKey: "penalty-issued", severity: "warning", payload: { previousCode: 0, code: 5 }, evidenceSemanticIds: ["race.penalty-code"] });
    expect(run(triggerPenalties, s, "acc", code(5), 2000)).toBeNull();
    expectFires(run(triggerPenalties, s, "acc", code(21), 3000), "acc", "penalties", { payload: { previousCode: 5, code: 21 } });
    expect(run(triggerPenalties, s, "acc", code(0), 4000)).toBeNull();
    expectFires(run(triggerPenalties, s, "acc", code(1), 5000), "acc", "penalties", { payload: { previousCode: 0, code: 1 } });
  });
  test("acc penalty code: first valid sample arms even if non-zero; codes outside 0..21, fractions, stale or missing disarm and re-arm silently", () => {
    const s = createPreviousValueState();
    expect(run(triggerPenalties, s, "acc", code(7), 0)).toBeNull();
    for (const bad of [22, -1, 1.5, "5", Number.NaN, undefined, STALE]) {
      expect(run(triggerPenalties, s, "acc", code(bad), 1000)).toBeNull();
      expect(run(triggerPenalties, s, "acc", code(9), 2000)).toBeNull();
      expect(run(triggerPenalties, s, "acc", code(9), 3000)).toBeNull();
    }
    expectFires(run(triggerPenalties, s, "acc", code(10), 4000), "acc", "penalties", { payload: { previousCode: 9, code: 10 } });
    expect(run(triggerPenalties, s, "acc", {}, 5000)).toBeNull();
    expect(run(triggerPenalties, s, "acc", code(0), 6000)).toBeNull();
  });
  test("acc penalty code boundary: 21 is accepted, 22 is rejected, using the ACC code channel only (race.penalties is ignored)", () => {
    const s = createPreviousValueState();
    run(triggerPenalties, s, "acc", code(0), 0);
    expectFires(run(triggerPenalties, s, "acc", { "race.penalties": 3, ...code(21) }, 1000), "acc", "penalties", { payload: { previousCode: 0, code: 21 } });
    const t = createPreviousValueState();
    run(triggerPenalties, t, "acc", code(0), 0);
    expect(run(triggerPenalties, t, "acc", { "race.penalties": 3, ...code(22) }, 1000)).toBeNull();
    const u = createPreviousValueState();
    run(triggerPenalties, u, "acc", count(0), 0);
    expect(run(triggerPenalties, u, "acc", count(2), 1000)).toBeNull();
  });

  for (const game of GAMES.filter((g) => g !== "acc")) {
    test(`${game} penalties: fires a warning when the penalty count rises (0 to 1), silent when unchanged, lower, or after the arming sample`, () => {
      const s = createPreviousValueState();
      expect(run(triggerPenalties, s, game, count(0), 0)).toBeNull();
      expect(run(triggerPenalties, s, game, count(0), 1000)).toBeNull();
      expectFiresExactly(run(triggerPenalties, s, game, count(1), 2000), game, "penalties", { eventKey: "penalty-issued", severity: "warning", payload: { previous: 0, count: 1 }, evidenceSemanticIds: ["race.penalties"] });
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

  for (const game of NON_LMU) {
    test(`${game} flag-change: green to yellow fires a warning once the flag is held 500 ms (499 ms silent)`, () => {
      const s = createPreviousValueState();
      expect(run(triggerFlagsMonitor, s, game, status("green"), 0)).toBeNull();
      expect(run(triggerFlagsMonitor, s, game, status("yellow"), 1000)).toBeNull();
      expect(run(triggerFlagsMonitor, s, game, status("yellow"), 1499)).toBeNull();
      expectFiresExactly(run(triggerFlagsMonitor, s, game, status("yellow"), 1500), game, "flags", { eventKey: "flag-change", severity: "warning", payload: { previous: "green", current: "yellow" }, evidenceSemanticIds: evidence });
      expect(run(triggerFlagsMonitor, s, game, status("yellow"), 1600)).toBeNull();
      expect(run(triggerFlagsMonitor, s, game, status("yellow"), 20000)).toBeNull();
    });
    test(`${game} flag-change: red and black fire immediately without the 500 ms settle`, () => {
      for (const urgent of ["red", "black"]) {
        const s = createPreviousValueState();
        run(triggerFlagsMonitor, s, game, status("green"), 0);
        expectFiresExactly(run(triggerFlagsMonitor, s, game, status(urgent), 1000), game, "flags", { eventKey: "flag-change", severity: "warning", payload: { previous: "green", current: urgent }, evidenceSemanticIds: evidence });
      }
    });
    test(`${game} flag-change: a flicker restarts the 500 ms clock, a revert to the previous flag cancels, a missing flag cancels`, () => {
      const s = createPreviousValueState();
      run(triggerFlagsMonitor, s, game, status("green"), 0);
      expect(run(triggerFlagsMonitor, s, game, status("yellow"), 1000)).toBeNull();
      expect(run(triggerFlagsMonitor, s, game, status("blue"), 1300)).toBeNull();
      expect(run(triggerFlagsMonitor, s, game, status("blue"), 1799)).toBeNull();
      expectFires(run(triggerFlagsMonitor, s, game, status("blue"), 1800), game, "flags", { payload: { previous: "green", current: "blue" } });
      expect(run(triggerFlagsMonitor, s, game, status("yellow"), 2000)).toBeNull();
      expect(run(triggerFlagsMonitor, s, game, status("blue"), 2200)).toBeNull();
      expect(run(triggerFlagsMonitor, s, game, status("yellow"), 2300)).toBeNull();
      expect(run(triggerFlagsMonitor, s, game, status("yellow"), 2700)).toBeNull();
      expect(run(triggerFlagsMonitor, s, game, {}, 2800)).toBeNull();
      expect(run(triggerFlagsMonitor, s, game, status("yellow"), 2900)).toBeNull();
      expect(run(triggerFlagsMonitor, s, game, status("yellow"), 3399)).toBeNull();
      expectFires(run(triggerFlagsMonitor, s, game, status("yellow"), 3400), game, "flags", { payload: { previous: "blue", current: "yellow" } });
    });
    test(`${game} flag-change: held back in pit or formation, fires after leaving them, without restarting the clock`, () => {
      for (const blocked of [{ pit: true }, { formation: true }] as const) {
        const s = createPreviousValueState();
        run(triggerFlagsMonitor, s, game, status("green"), 0);
        expect(run(triggerFlagsMonitor, s, game, status("yellow"), 1000, blocked)).toBeNull();
        expect(run(triggerFlagsMonitor, s, game, status("yellow"), 5000, blocked)).toBeNull();
        expectFires(run(triggerFlagsMonitor, s, game, status("yellow"), 5100), game, "flags", { payload: { previous: "green", current: "yellow" } });
      }
      const s = createPreviousValueState();
      run(triggerFlagsMonitor, s, game, status("green"), 0);
      expect(run(triggerFlagsMonitor, s, game, status("red"), 1000, { pit: true })).toBeNull();
      expectFires(run(triggerFlagsMonitor, s, game, status("red"), 1001), game, "flags", { payload: { current: "red" } });
    });
    test(`${game} flag-change: arming sample never fires; arming on a missing flag reports previous as "undefined" on the first flag`, () => {
      const s = createPreviousValueState();
      expect(run(triggerFlagsMonitor, s, game, status("red"), 0)).toBeNull();
      expect(run(triggerFlagsMonitor, s, game, status("red"), 1000)).toBeNull();
      const t = createPreviousValueState();
      expect(run(triggerFlagsMonitor, t, game, {}, 0)).toBeNull();
      expect(run(triggerFlagsMonitor, t, game, status("yellow"), 1000)).toBeNull();
      expectFires(run(triggerFlagsMonitor, t, game, status("yellow"), 1500), game, "flags", { payload: { previous: "undefined", current: "yellow" } });
    });
    for (const mechanical of ["orange", "orange_circle", "repair"]) {
      test(`${game} flag-change: mechanical flag ${mechanical} repeats once with reminder true on the next lap, not twice, not in pit`, () => {
        const s = createPreviousValueState();
        run(triggerFlagsMonitor, s, game, status("green", 4), 0);
        expect(run(triggerFlagsMonitor, s, game, status(mechanical, 4), 1000)).toBeNull();
        expectFires(run(triggerFlagsMonitor, s, game, status(mechanical, 4), 1500), game, "flags", { payload: { previous: "green", current: mechanical } });
        expect(run(triggerFlagsMonitor, s, game, status(mechanical, 4), 2000)).toBeNull();
        expect(run(triggerFlagsMonitor, s, game, status(mechanical, 5), 3000, { pit: true })).toBeNull();
        expectFiresExactly(run(triggerFlagsMonitor, s, game, status(mechanical, 5), 4000), game, "flags", { eventKey: "flag-change", severity: "warning", payload: { previous: mechanical, current: mechanical, reminder: true }, evidenceSemanticIds: ["race.flag-status", "timing.lap-number"] });
        expect(run(triggerFlagsMonitor, s, game, status(mechanical, 6), 5000)).toBeNull();
        expect(run(triggerFlagsMonitor, s, game, status(mechanical, 7), 6000)).toBeNull();
      });
    }
    test(`${game} flag-change: no reminder for non-mechanical yellow, or when the lap number is missing`, () => {
      const s = createPreviousValueState();
      run(triggerFlagsMonitor, s, game, status("green", 4), 0);
      run(triggerFlagsMonitor, s, game, status("yellow", 4), 1000);
      expectFires(run(triggerFlagsMonitor, s, game, status("yellow", 4), 1500), game, "flags", {});
      expect(run(triggerFlagsMonitor, s, game, status("yellow", 5), 3000)).toBeNull();
      const t = createPreviousValueState();
      run(triggerFlagsMonitor, t, game, status("green"), 0);
      run(triggerFlagsMonitor, t, game, status("orange"), 1000);
      expectFires(run(triggerFlagsMonitor, t, game, status("orange"), 1500), game, "flags", {});
      expect(run(triggerFlagsMonitor, t, game, status("orange", 9), 3000)).toBeNull();
    });
    test(`${game} flag-change: falls back to session flags - repair bit 0x00100000 reads as repair, other bits as none, flag-status wins when present`, () => {
      const sf = (value: unknown): Values => ({ "session.session-flags": value });
      const s = createPreviousValueState();
      expect(run(triggerFlagsMonitor, s, game, sf(0), 0)).toBeNull();
      expect(run(triggerFlagsMonitor, s, game, sf(0x00100000), 1000)).toBeNull();
      expectFiresExactly(run(triggerFlagsMonitor, s, game, sf(0x00100000), 1500), game, "flags", { eventKey: "flag-change", severity: "warning", payload: { previous: "none", current: "repair" }, evidenceSemanticIds: ["session.session-flags"] });
      expect(run(triggerFlagsMonitor, s, game, sf(0x00100001), 2000)).toBeNull();
      expect(run(triggerFlagsMonitor, s, game, sf(0x00000001), 2500)).toBeNull();
      expectFires(run(triggerFlagsMonitor, s, game, sf(0x00000001), 3000), game, "flags", { payload: { previous: "repair", current: "none" } });
      const t = createPreviousValueState();
      run(triggerFlagsMonitor, t, game, { ...sf(0x00100000), ...status("green") }, 0);
      expect(run(triggerFlagsMonitor, t, game, { ...sf(0), ...status("green") }, 1000)).toBeNull();
      expect(run(triggerFlagsMonitor, t, game, { ...sf("x"), ...status("green") }, 2000)).toBeNull();
      expect(run(triggerFlagsMonitor, t, game, sf("x"), 3000)).toBeNull();
    });
    test(`${game} flag-change: ignores LMU-only channels (yellow-flag-state, sector flags, primary flag)`, () => {
      const s = createPreviousValueState();
      run(triggerFlagsMonitor, s, game, status("green"), 0);
      const lmuOnly = { "race.yellow-flag-state": 7, "race.sector-flags": [1, 1, 1], "race.primary-flag": 6 };
      for (const ms of [1000, 2000, 5000]) expect(run(triggerFlagsMonitor, s, game, lmuOnly, ms)).toBeNull();
    });
  }

  describe("lmu", () => {
    const lmu = (values: Values) => values;
    const armedGreen = () => { const s = createPreviousValueState(); expect(run(triggerFlagsMonitor, s, "lmu", lmu({ "race.primary-flag": 0 }), 0)).toBeNull(); return s; };
    const fireAfterSettle = (s: PreviousValueState, values: Values) => { run(triggerFlagsMonitor, s, "lmu", values, 1000); expect(run(triggerFlagsMonitor, s, "lmu", values, 1499)).toBeNull(); return run(triggerFlagsMonitor, s, "lmu", values, 1500); };

    test("lmu flag-change: yellow-flag-state 1 to 5 read as yellow after the 500 ms settle", () => {
      for (const state of [1, 2, 3, 4, 5]) {
        expectFiresExactly(fireAfterSettle(armedGreen(), lmu({ "race.yellow-flag-state": state, "race.primary-flag": 0 })), "lmu", "flags", { eventKey: "flag-change", severity: "warning", payload: { previous: "green", current: "yellow" }, evidenceSemanticIds: ["race.yellow-flag-state"] });
      }
    });
    test("lmu flag-change: yellow-flag-state 7 reads as red and fires immediately; state 0 and 6 are not yellow or red", () => {
      expectFiresExactly(run(triggerFlagsMonitor, armedGreen(), "lmu", lmu({ "race.yellow-flag-state": 7 }), 1000), "lmu", "flags", { eventKey: "flag-change", severity: "warning", payload: { previous: "green", current: "red" }, evidenceSemanticIds: ["race.yellow-flag-state"] });
      for (const state of [0, 6, 8]) {
        const s = armedGreen();
        expect(run(triggerFlagsMonitor, s, "lmu", lmu({ "race.yellow-flag-state": state, "race.primary-flag": 0 }), 1000)).toBeNull();
        expect(run(triggerFlagsMonitor, s, "lmu", lmu({ "race.yellow-flag-state": state, "race.primary-flag": 0 }), 5000)).toBeNull();
      }
    });
    test("lmu flag-change: any sector flag above 0 reads as yellow, all zero does not", () => {
      expectFiresExactly(fireAfterSettle(armedGreen(), lmu({ "race.sector-flags": [0, 1, 0], "race.primary-flag": 0 })), "lmu", "flags", { eventKey: "flag-change", severity: "warning", payload: { previous: "green", current: "yellow" }, evidenceSemanticIds: ["race.sector-flags"] });
      const s = armedGreen();
      expect(run(triggerFlagsMonitor, s, "lmu", lmu({ "race.sector-flags": [0, 0, 0], "race.primary-flag": 0 }), 1000)).toBeNull();
      expect(run(triggerFlagsMonitor, s, "lmu", lmu({ "race.sector-flags": [0, 0, 0], "race.primary-flag": 0 }), 9000)).toBeNull();
    });
    test("lmu flag-change: primary flag 6 reads as blue, 0 as green, other codes as no flag", () => {
      expectFiresExactly(fireAfterSettle(armedGreen(), lmu({ "race.primary-flag": 6 })), "lmu", "flags", { eventKey: "flag-change", severity: "warning", payload: { previous: "green", current: "blue" }, evidenceSemanticIds: ["race.primary-flag"] });
      const s = armedGreen();
      run(triggerFlagsMonitor, s, "lmu", lmu({ "race.primary-flag": 6 }), 1000);
      run(triggerFlagsMonitor, s, "lmu", lmu({ "race.primary-flag": 6 }), 1500);
      expect(run(triggerFlagsMonitor, s, "lmu", lmu({ "race.primary-flag": 0 }), 2000)).toBeNull();
      expectFires(run(triggerFlagsMonitor, s, "lmu", lmu({ "race.primary-flag": 0 }), 2500), "lmu", "flags", { payload: { previous: "blue", current: "green" }, evidenceSemanticIds: ["race.primary-flag"] });
      const t = armedGreen();
      for (const ms of [1000, 3000, 9000]) expect(run(triggerFlagsMonitor, t, "lmu", lmu({ "race.primary-flag": 3 }), ms)).toBeNull();
    });
    test("lmu flag-change: yellow-flag-state outranks sector flags, which outrank the primary flag", () => {
      const s = armedGreen();
      expectFires(fireAfterSettle(s, lmu({ "race.yellow-flag-state": 2, "race.sector-flags": [1, 0, 0], "race.primary-flag": 6 })), "lmu", "flags", { payload: { current: "yellow" }, evidenceSemanticIds: ["race.yellow-flag-state"] });
      const t = armedGreen();
      expectFires(fireAfterSettle(t, lmu({ "race.sector-flags": [1, 0, 0], "race.primary-flag": 6 })), "lmu", "flags", { payload: { current: "yellow" }, evidenceSemanticIds: ["race.sector-flags"] });
    });
    test("lmu flag-change: held back in pit and formation; mechanical reminder never applies to lmu colours", () => {
      for (const blocked of [{ pit: true }, { formation: true }] as const) {
        const s = armedGreen();
        expect(run(triggerFlagsMonitor, s, "lmu", lmu({ "race.yellow-flag-state": 2 }), 1000, blocked)).toBeNull();
        expect(run(triggerFlagsMonitor, s, "lmu", lmu({ "race.yellow-flag-state": 2 }), 2000, blocked)).toBeNull();
        expectFires(run(triggerFlagsMonitor, s, "lmu", lmu({ "race.yellow-flag-state": 2 }), 2100), "lmu", "flags", { payload: { current: "yellow" } });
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
    expect(run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(true), 2000)).toEqual({ eventKey: "drs-open", severity: "info", payload: { active: true }, evidenceSemanticIds: ["aero.drs-active"] });
    expect(run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(true), 3000)).toBeNull();
    expect(run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(false), 4000)).toEqual({ eventKey: "drs-closed", severity: "info", payload: { active: false }, evidenceSemanticIds: ["aero.drs-active"] });
    expect(run(triggerOvertakingAidsMonitor, s, "ac-evo", evo(true), 5000)).toMatchObject({ eventKey: "drs-open" });
  });
  test("ac-evo drs: a sample that fails a gate disarms, and the first sample after it is silent even if the flap changed", () => {
    const gates: [string, Values, Partial<RaceEngineerTriggerContextV1>][] = [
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
      : { id: "weather.rain-intensity", clear: 0, light: 0.49, heavy: 0.5, lightPayload: 0.49, heavyPayload: 0.5 };

  for (const game of GAMES) {
    const c = perGame(game);
    const at = (value: unknown): Values => ({ [c.id]: value });
    test(`${game} rain-changed: fires an info on clear to light to heavy to clear, with intensity and bucket, 10000 ms apart`, () => {
      const s = createPreviousValueState();
      expect(run(triggerConditionsMonitor, s, game, at(c.clear), 0)).toBeNull();
      expectFiresExactly(run(triggerConditionsMonitor, s, game, at(c.light), 10000), game, "rain", { eventKey: "rain-changed", severity: "info", payload: { intensity: c.lightPayload, bucket: "light" }, evidenceSemanticIds: ids(c.id) });
      expectFiresExactly(run(triggerConditionsMonitor, s, game, at(c.heavy), 20000), game, "rain", { eventKey: "rain-changed", severity: "info", payload: { intensity: c.heavyPayload, bucket: "heavy" }, evidenceSemanticIds: ids(c.id) });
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
      const others = ["weather.weather-type", "weather.rain-intensity-code", "weather.rain-intensity"].filter((id) => id !== c.id);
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
  test("acc rain code buckets: 0 clear, 1 and 2 light, 3 to 5 heavy; fractions, below 0, above 5 and text are invalid and skipped", () => {
    const bucketOf = (value: unknown): string | null => {
      const s = createPreviousValueState();
      run(triggerConditionsMonitor, s, "acc", { "weather.rain-intensity-code": 0 }, 0);
      const out = run(triggerConditionsMonitor, s, "acc", { "weather.rain-intensity-code": value }, 10000);
      return (draftOf(out)?.payload.bucket as string | undefined) ?? null;
    };
    expect([0, 1, 2, 3, 4, 5, 6, -1, 1.5, "2", Number.NaN].map(bucketOf)).toEqual([null, "light", "light", "heavy", "heavy", "heavy", null, null, null, null, null]);
  });
  for (const game of GAMES.filter((g) => g !== "f1-2025" && g !== "acc")) {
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
