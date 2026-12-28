import { describe, expect, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import { generateRacePlanStints } from "@raceiq/race-strategy-core/contracts/generate-race-plan";
import { defaultMinPitStops } from "@raceiq/race-strategy-core/contracts/race-rules";
import { normalizeForecast } from "@raceiq/race-strategy-core/server/weather-forecast";
import type { RacePlanBaseline } from "@raceiq/shared/racing/strategy/race-plan";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import {
  optimizeRacePlan,
  optimizeRacePlanResult,
  type OptimizeRacePlanInput,
  type OptimizeRacePlanState,
} from "@raceiq/race-strategy-core/contracts/optimize-race-plan";
import type { PaceCell, PaceEvidence, PitTimeModel, WetnessBucket } from "@raceiq/shared/racing/strategy/race-time-strategy";

const thresholds = (_compound: string) => ({ cliffPct: 50, deadPct: 100 });

const metric = (value: number, unit: string) => ({
  value,
  unit,
  eligibleLaps: 10,
  source: "current-stint",
  provisional: false,
  unavailableReason: null,
});

function makeBaseline(gameId: GameId = "acc", compound = "Medium"): RacePlanBaseline {
  const tire = metric(0.01, "wearFraction/lap");
  const source = {
    id: "stint-1",
    sessionId: 1,
    gameId,
    fuelUnit: "L",
    compounds: [compound, compound, compound, compound],
    fuel: metric(1, "L/lap"),
    tires: [tire, tire, tire, tire],
    rateStatistics: { fuel: { p50: 1, p95: 1 }, tires: Array.from({ length: 4 }, () => ({ p50: 0.01, p95: 0.01 })) },
  };
  return {
    gameId,
    carId: "car",
    trackId: "track",
    pi: 500,
    fuelUnit: "L",
    compounds: [compound, compound, compound, compound],
    compatibility: {},
    fuel: metric(1, "L/lap"),
    tires: [tire, tire, tire, tire],
    averageLapSeconds: 90,
    paceLaps: 10,
    weather: "dry",
    sources: [source],
  } as unknown as RacePlanBaseline;
}

interface InputOptions {
  gameId?: GameId;
  totalLaps?: number;
  weather?: "any" | "dry" | "wet";
  fuelCapacity?: number;
  wearPerLap?: Record<string, number>;
  stints?: OptimizeRacePlanInput["stints"];
  overrides?: Partial<OptimizeRacePlanInput>;
}

function makeInput(options: InputOptions = {}): OptimizeRacePlanInput {
  const gameId = options.gameId ?? "acc";
  const totalLaps = options.totalLaps ?? 60;
  const weather = options.weather ?? "dry";
  const wearPerLap = options.wearPerLap ?? { Medium: 0.01, Soft: 0.02, Wet: 0.01, dry_compound: 0.01, wet_compound: 0.01 };
  return {
    name: "R",
    gameId,
    carId: "car",
    trackId: "track",
    pi: 500,
    totalLaps,
    raceLength: { mode: "laps" },
    weather,
    fuelUnit: "L",
    notes: "",
    generation: { fuelCapacity: options.fuelCapacity ?? 32, fuelReserve: 0, energyReserveFraction: 0 },
    stints: options.stints ?? [{
      endLap: totalLaps,
      startFuel: null,
      compounds: ["Medium", "Medium", "Medium", "Medium"],
      sourceSessionId: null,
      sourceStintId: null,
    }],
    baseline: makeBaseline(gameId),
    rates: { fuelPerLap: 1, wearPerLap },
    ...options.overrides,
  };
}

const R_PIT_TIME: PitTimeModel = {
  inLapLossSeconds: 8,
  outLapLossSeconds: 12,
  laneLossSeconds: 20,
  serviceBaseSeconds: 5,
  fuelSecondsPerUnit: 0,
  tyreChangeSeconds: 0,
  energySecondsPerFraction: 0,
  serviceComposition: "sum",
  standardError: 0.5,
  stops: 1,
  source: "measured",
};

function cell(
  compound: string | null,
  wetness: WetnessBucket,
  baseLapSeconds: number,
  overrides: Partial<PaceCell> = {},
): PaceCell {
  return {
    compound,
    wetness,
    baseLapSeconds,
    wearSlope: 10,
    fuelSlope: null,
    laps: 60,
    validLaps: 60,
    standardError: 0.01,
    confidence: "measured",
    ...overrides,
  };
}

function makeEvidence(cells: PaceCell[], pitTime: Partial<PitTimeModel> = {}): PaceEvidence {
  return {
    cells,
    pitTime: { ...R_PIT_TIME, ...pitTime },
    asOf: "2026-01-01T00:00:00.000Z",
    backfill: { pending: 0, done: true },
  };
}

const R_CELL = () => cell("Medium", "dry", 90);
const SOFT_CELL = (overrides: Partial<PaceCell> = {}) => cell("Soft", "dry", 89, overrides);

function expectTime(actual: number | null, expected: number): void {
  expect(actual).not.toBeNull();
  expect(actual!).toBeCloseTo(expected, 1);
}

describe("optimizeRacePlan scenario cases S1-S15", () => {
  test("S1 R plans four stop counts, recommends two stops through the margin gate, and computes stop windows", () => {
    const plans = optimizeRacePlan(makeInput(), makeEvidence([R_CELL()]), thresholds);
    expect(plans).toHaveLength(4);
    const [recommended, oneStop, threeStops, fourStops] = plans;
    expect(recommended!.stints.map((stint) => stint.endLap)).toEqual([20, 40, 60]);
    expectTime(recommended!.projection.raceSeconds, 5507);
    expect(recommended!.projection.pitSeconds).toBeCloseTo(50, 1);
    expect(recommended!.projection.basis).toBe("race-time");
    expect(recommended!.projection.confidence).toBe("measured");
    expect(recommended!.tags).toEqual(["recommended", "fastest"]);
    expect(recommended!.stopWindows).toEqual([
      { earliest: 17, ideal: 20, latest: 23 },
      { earliest: 37, ideal: 40, latest: 43 },
    ]);
    expect(recommended!.label.startsWith("2 stops")).toBe(true);

    expect(oneStop!.stints.map((stint) => stint.endLap)).toEqual([30, 60]);
    expectTime(oneStop!.projection.raceSeconds, 5512);
    expect(oneStop!.deltaSeconds).toBeCloseTo(5, 1);
    expect(oneStop!.tags).toContain("fewest-stops");

    expect(threeStops!.stints.map((stint) => stint.endLap)).toEqual([15, 30, 45, 60]);
    expectTime(threeStops!.projection.raceSeconds, 5517);
    expect(threeStops!.deltaSeconds).toBeCloseTo(10, 1);

    expect(fourStops!.stints.map((stint) => stint.endLap)).toEqual([12, 24, 36, 48, 60]);
    expectTime(fourStops!.projection.raceSeconds, 5533);
    expect(fourStops!.deltaSeconds).toBeCloseTo(26, 1);
  });

  test("S2 larger error margins keep the fewer-stop plan recommended while the faster plan carries fastest", () => {
    const evidence = makeEvidence([cell("Medium", "dry", 90, { standardError: 0.05 })], { standardError: 3 });
    const plans = optimizeRacePlan(makeInput(), evidence, thresholds);
    const [recommended, faster, threeStops, fourStops] = plans;
    expect(recommended!.projection.stops).toBe(1);
    expectTime(recommended!.projection.raceSeconds, 5512);
    expect(recommended!.tags).toEqual(["recommended", "fewest-stops"]);
    expect(faster!.projection.stops).toBe(2);
    expectTime(faster!.projection.raceSeconds, 5507);
    expect(faster!.deltaSeconds).toBeCloseTo(-5, 1);
    expect(faster!.projection.marginSeconds).toBeCloseTo(9, 1);
    expect(faster!.tags).toContain("fastest");
    expect(threeStops!.deltaSeconds).toBeCloseTo(5, 1);
    expect(fourStops!.deltaSeconds).toBeCloseTo(21, 1);
  });

  test("S3 a 40 second pit loss changes the best plan to one stop", () => {
    const evidence = makeEvidence([R_CELL()], { laneLossSeconds: 35, serviceBaseSeconds: 5 });
    const plans = optimizeRacePlan(makeInput(), evidence, thresholds);
    expect(plans[0]!.projection.stops).toBe(1);
    expectTime(plans[0]!.projection.raceSeconds, 5527);
    expect(plans[0]!.projection.pitSeconds).toBeCloseTo(40, 1);
    expectTime(plans[1]!.projection.raceSeconds, 5537);
    expect(plans[1]!.deltaSeconds).toBeCloseTo(10, 1);
  });

  test("S4 minPitStops is a hard lower bound", () => {
    const plans = optimizeRacePlan(makeInput({ overrides: { minPitStops: 3 } }), makeEvidence([R_CELL()]), thresholds);
    expect(plans.every((plan) => plan.projection.stops >= 3)).toBe(true);
    expect(plans[0]!.projection.stops).toBe(3);
    expect(plans[0]!.stints.map((stint) => stint.endLap)).toEqual([15, 30, 45, 60]);
    expectTime(plans[0]!.projection.raceSeconds, 5517);
    expect(plans[0]!.projection.pitSeconds).toBeCloseTo(75, 1);
  });

  test("S5 cold start returns the generated fewest-stops stints with low confidence and no race time", () => {
    const input = makeInput();
    const expectedStints = generateRacePlanStints(makeBaseline(), 60, 32, 0, thresholds);
    expect(expectedStints).not.toBeNull();
    const plans = optimizeRacePlan(input, makeEvidence([], { source: "settings" }), thresholds);
    expect(plans).toHaveLength(1);
    const plan = plans[0]!;
    expect(plan.stints).toEqual(expectedStints!);
    expect(plan.projection.basis).toBe("fewest-stops");
    expect(plan.projection.raceSeconds).toBeNull();
    expect(plan.projection.pitSeconds).toBeCloseTo(25, 1);
    expect(plan.projection.confidence).toBe("low");
    expect(plan.tags).toEqual(["recommended", "fastest", "fewest-stops"]);
    expect(plan.projection.stops).toBe(1);
  });

  test("S6 expected conditions make dry compounds infeasible in wet conditions and cold start never invents Medium", () => {
    const wetStint = {
      endLap: 60,
      startFuel: null,
      compounds: ["Wet", "Wet", "Wet", "Wet"] as [string | null, string | null, string | null, string | null],
      sourceSessionId: null,
      sourceStintId: null,
      expectedConditions: "wet" as const,
    };
    const input = makeInput({ stints: [wetStint] });
    const withWet = optimizeRacePlan(makeInput({ stints: [wetStint] }), makeEvidence([R_CELL(), cell("Wet", "wet", 91)]), thresholds);
    expect(withWet.length).toBeGreaterThan(0);
    for (const plan of withWet) {
      for (const stint of plan.stints) {
        expect(stint.compounds.every((compound) => compound === "Wet")).toBe(true);
        expect(stint.expectedConditions).toBe("wet");
      }
      expect(plan.label).not.toContain("Medium");
      expect(plan.conditionsSource.every((source) => source === "driver")).toBe(true);
    }
    const cold = optimizeRacePlan(input, makeEvidence([R_CELL()]), thresholds);
    expect(cold).toHaveLength(1);
    expect(cold[0]!.projection.basis).toBe("fewest-stops");
    for (const stint of cold[0]!.stints) {
      expect(stint.compounds.some((compound) => compound?.toLowerCase() === "medium")).toBe(false);
    }
    expect(cold[0]!.label).not.toContain("Medium");
  });

  const driverStint = (endLap: number, expectedConditions: WetnessBucket, compound: string): OptimizeRacePlanInput["stints"][number] => ({
    endLap,
    startFuel: null,
    compounds: [compound, compound, compound, compound],
    sourceSessionId: null,
    sourceStintId: null,
    expectedConditions,
  });
  const showers = [driverStint(25, "dry", "Medium"), driverStint(35, "very-wet", "Wet"), driverStint(45, "damp", "Wet"), driverStint(60, "dry", "Medium")];

  test("a stint over laps the driver marked wet is planned for its wettest lap", () => {
    const input = makeInput({ stints: showers });
    const plans = optimizeRacePlan(input, makeEvidence([R_CELL(), cell("Wet", "very-wet", 95), cell("Wet", "damp", 93)]), thresholds);
    expect(plans.length).toBeGreaterThan(0);
    for (const plan of plans) {
      let start = 1;
      for (const stint of plan.stints) {
        const wettest = start <= 35 && stint.endLap >= 26 ? "very-wet" : start <= 45 && stint.endLap >= 36 ? "damp" : "dry";
        expect(stint.expectedConditions, `laps ${start}-${stint.endLap}`).toBe(wettest);
        expect(stint.compounds[0], `laps ${start}-${stint.endLap}`).toBe(wettest === "dry" ? "Medium" : "Wet");
        start = stint.endLap + 1;
      }
    }
  });

  test("a shower between dry stints without wet pace still gets a fewest-stops plan, with no dry tire in the wet", () => {
    const [plan] = optimizeRacePlan(makeInput({ stints: [showers[0]!, showers[1]!, driverStint(60, "dry", "Medium")] }), makeEvidence([R_CELL()]), thresholds);
    expect(plan!.projection.basis).toBe("fewest-stops");
    let start = 1;
    for (const stint of plan!.stints) {
      if (start <= 35 && stint.endLap >= 26) expect(stint.compounds, `laps ${start}-${stint.endLap}`).not.toContain("Medium");
      start = stint.endLap + 1;
    }
  });

  test("S7 F1 without refuelling cannot complete a race longer than its fuel", () => {
    const input = makeInput({ gameId: "f1-2025", totalLaps: 60 });
    const result = optimizeRacePlanResult(input, makeEvidence([R_CELL()]), thresholds);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("no-feasible-plan");
    expect(() => optimizeRacePlan(input, makeEvidence([R_CELL()]), thresholds)).toThrow();
  });

  test("S9 Soft compound creates strategy options grouped by stop count and compound set", () => {
    const evidence = makeEvidence([R_CELL(), SOFT_CELL()]);
    const plans = optimizeRacePlan(makeInput(), evidence, thresholds);
    expect(plans).toHaveLength(4);
    const keys = plans.map((plan) => {
      const compounds = plan.stints.map((stint) => stint.compounds[0] ?? "").sort();
      return `${plan.projection.stops}|${compounds.join(",")}`;
    });
    expect(new Set(keys).size).toBe(keys.length);

    const recommended = plans[0]!;
    expect(recommended.label).toBe("3 stops · Soft × 4");
    expect(recommended.stints.map((stint) => stint.endLap)).toEqual([15, 30, 45, 60]);
    expectTime(recommended.projection.raceSeconds, 5499);

    const second = plans[1]!;
    expect(second.label).toBe("2 stops · Soft – Soft – Medium");
    expect(second.stints.map((stint) => stint.endLap)).toEqual([18, 36, 60]);
    expectTime(second.projection.raceSeconds, 5502.8);
    expect(second.projection.stops).toBe(2);
    expect(second.projection.pitSeconds).toBeCloseTo(50, 1);
    expect(second.deltaSeconds).toBeCloseTo(3.8, 1);
    expect(plans.map((plan) => plan.label)).not.toContain("2 stops · Soft – Medium – Soft");
    expect(plans.map((plan) => plan.label)).not.toContain("2 stops · Medium – Soft – Soft");
    for (const plan of plans) {
      if (plan.projection.stops !== 1) continue;
      for (const stint of plan.stints) {
        if (stint.compounds[0] === "Soft") {
          const previous = plan.stints[plan.stints.indexOf(stint) - 1]?.endLap ?? 0;
          expect(stint.endLap - previous).toBeLessThanOrEqual(25);
        }
      }
    }
  });

  test("S9b a chosen starting compound fixes every option's first stint, matching recorded spelling", () => {
    const evidence = makeEvidence([R_CELL(), SOFT_CELL()]);
    const plans = optimizeRacePlan({ ...makeInput(), startingCompound: "medium" }, evidence, thresholds);
    expect(plans.length).toBeGreaterThan(0);
    for (const plan of plans) expect(plan.stints[0]!.compounds).toEqual(["Medium", "Medium", "Medium", "Medium"]);
  });

  test("S10 short race recommends zero stops on Soft and preserves F1 conditional two-compound rule", () => {
    const evidence = makeEvidence([R_CELL(), SOFT_CELL()]);
    const plans = optimizeRacePlan(makeInput({ totalLaps: 12 }), evidence, thresholds);
    expect(plans[0]!.label).toBe("0 stops · Soft");
    expectTime(plans[0]!.projection.raceSeconds, 1081.2);
    expect(plans[0]!.projection.pitSeconds).toBeCloseTo(0, 1);
    expect(plans[0]!.tags).toEqual(["recommended", "fastest", "fewest-stops"]);
    expect(plans[1]!.label).toBe("0 stops · Medium");
    expectTime(plans[1]!.projection.raceSeconds, 1086.6);
    expect(plans[1]!.deltaSeconds).toBeCloseTo(5.4, 1);
    expect(plans[2]!.label).toBe("1 stop · Soft – Soft");
    expect(plans[2]!.stints.map((stint) => stint.endLap)).toEqual([6, 12]);
    expectTime(plans[2]!.projection.raceSeconds, 1099);
    expect(plans[2]!.deltaSeconds).toBeCloseTo(17.8, 1);

    const f1Base = optimizeRacePlan(makeInput({ gameId: "f1-2025", totalLaps: 12, overrides: { minPitStops: 0 } }), evidence, thresholds);
    expect(f1Base[0]!.label).toBe("0 stops · Soft");
    const f1Min1 = optimizeRacePlan(makeInput({ gameId: "f1-2025", totalLaps: 12, overrides: { minPitStops: 1 } }), evidence, thresholds);
    expect(f1Min1.length).toBeGreaterThan(0);
    for (const plan of f1Min1) {
      expect(plan.projection.stops).toBeGreaterThanOrEqual(1);
      const dryCompounds = new Set(plan.stints.map((stint) => stint.compounds[0]).filter((compound): compound is string => compound != null));
      expect(dryCompounds.size).toBeGreaterThanOrEqual(2);
    }
  });

  test("E3 a dry F1 forecast marks both dry-compound stints as forecast", () => {
    const forecast = normalizeForecast({ gameId: "f1-2025", f1: { weatherForecastSamples: [0, 10, 20].map((timeOffsetMinutes) => ({ timeOffsetMinutes, weather: 0, rainPercentage: 0 })) } } as unknown as TelemetryPacket);
    const [best] = optimizeRacePlan(makeInput({ gameId: "f1-2025", totalLaps: 12, weather: "any" }), makeEvidence([R_CELL(), SOFT_CELL()]), thresholds, forecast);
    expect(new Set(best!.stints.map((stint) => stint.compounds[0]))).toEqual(new Set(["Soft", "Medium"]));
    expect(best!.conditionsSource).toEqual(best!.stints.map(() => "forecast"));
    expect(best!.stints.every((stint) => stint.expectedConditions === "dry")).toBe(true);
  });

  test("E3 rain late in the LMU forecast puts the last stints on wets and keeps a stint the driver set", () => {
    const race = { START: { rainChance: 0 }, NODE_25: { rainChance: 0 }, NODE_50: { rainChance: 0 }, NODE_75: { rainChance: 0.5 }, FINISH: { rainChance: 0.6 } };
    const raceSeconds = 60 * 90;
    const forecast = normalizeForecast({ gameId: "lmu", lmu: { weatherForecast: { race } } } as unknown as TelemetryPacket, raceSeconds);
    const evidence = makeEvidence([R_CELL(), cell("Medium", "damp", 96), cell("Wet", "damp", 97), cell("Wet", "wet", 100)]);
    const input = makeInput({ gameId: "lmu", weather: "any", overrides: { raceLength: { mode: "time", durationSeconds: raceSeconds, averageLapSeconds: 90 } } });
    const [best] = optimizeRacePlan(input, evidence, thresholds, forecast);
    const shown = (plan: typeof best) => plan!.stints.map((stint, index) => [stint.compounds[0], stint.expectedConditions, plan!.conditionsSource[index]]);
    expect(shown(best).at(0)).toEqual(["Medium", "dry", "forecast"]);
    expect(shown(best).at(-1)).toEqual(["Wet", "wet", "forecast"]);

    const stints = best!.stints.map((stint, index) => index === 0 ? { ...stint, expectedConditions: "damp" as const } : stint);
    const [again] = optimizeRacePlan({ ...input, stints }, evidence, thresholds, forecast);
    expect(shown(again).at(0)!.slice(1)).toEqual(["damp", "driver"]);
  });

  test("S11 a compound that cannot last the race is never offered with zero stops", () => {
    const plans = optimizeRacePlan(makeInput({ totalLaps: 30 }), makeEvidence([R_CELL(), SOFT_CELL()]), thresholds);
    expect(plans[0]!.label).toBe("1 stop · Soft – Soft");
    expect(plans[0]!.stints.map((stint) => stint.endLap)).toEqual([15, 30]);
    expectTime(plans[0]!.projection.raceSeconds, 2737);
    const mediumZero = plans.find((plan) => plan.label === "0 stops · Medium")!;
    expect(mediumZero).toBeDefined();
    expectTime(mediumZero.projection.raceSeconds, 2743.5);
    expect(mediumZero.deltaSeconds).toBeCloseTo(6.5, 1);
    expect(mediumZero.tags).toContain("fewest-stops");
    expect(plans.some((plan) => plan.label === "0 stops · Soft")).toBe(false);
  });

  test("S12 beyond measured tyre age lowers confidence and increases the margin", () => {
    const plans = optimizeRacePlan(
      makeInput({ totalLaps: 12 }),
      makeEvidence([R_CELL(), SOFT_CELL({ laps: 5, validLaps: 5 })]),
      thresholds,
    );
    const softZero = plans.find((plan) => plan.label === "0 stops · Soft")!;
    expect(softZero).toBeDefined();
    expect(softZero.projection.confidence).toBe("low");
    expect(softZero.projection.marginSeconds).toBeGreaterThan(0.12);
    expectTime(softZero.projection.raceSeconds, 1081.2);
  });

  test("S13 maxPitStops is a hard upper bound", () => {
    const plans = optimizeRacePlan(makeInput({ overrides: { maxPitStops: 1 } }), makeEvidence([R_CELL()]), thresholds);
    expect(plans).toHaveLength(1);
    expect(plans[0]!.projection.stops).toBe(1);
    expect(plans[0]!.stints.map((stint) => stint.endLap)).toEqual([30, 60]);
    expectTime(plans[0]!.projection.raceSeconds, 5512);
    expect(plans[0]!.tags).toEqual(["recommended", "fastest", "fewest-stops"]);
  });

  test("S14 an impossible maximum returns the typed limit failure and inverted limits are invalid", () => {
    const impossible = optimizeRacePlanResult(makeInput({ overrides: { maxPitStops: 0 } }), makeEvidence([R_CELL()]), thresholds);
    expect(impossible.ok).toBe(false);
    if (!impossible.ok) {
      expect(impossible.error.code).toBe("limit-cannot-be-met");
      expect(impossible.error.limit).toBe("maxPitStops");
      expect(impossible.error.constraint).toBe("fuel");
    }
    const invalid = optimizeRacePlanResult(makeInput({ overrides: { minPitStops: 2, maxPitStops: 1 } }), makeEvidence([R_CELL()]), thresholds);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.error.code).toBe("invalid-pit-stop-limits");
      expect(invalid.error.limit).toBe("minPitStops");
    }
  });

  test("S15 equal minimum and maximum pit stops yield exactly that stop count", () => {
    const plans = optimizeRacePlan(
      makeInput({ overrides: { minPitStops: 2, maxPitStops: 2 } }),
      makeEvidence([R_CELL()]),
      thresholds,
    );
    expect(plans).toHaveLength(1);
    expect(plans[0]!.projection.stops).toBe(2);
    expect(plans[0]!.stints.map((stint) => stint.endLap)).toEqual([20, 40, 60]);
    expectTime(plans[0]!.projection.raceSeconds, 5507);
    expect(plans[0]!.projection.pitSeconds).toBeCloseTo(50, 1);
  });
});

describe("optimizeRacePlan stop limits and offered plans", () => {
  test("a minimum that cannot fit the distance names what blocks it", () => {
    const failure = (maxPitStops?: number) => optimizeRacePlanResult(makeInput({ totalLaps: 3, overrides: { minPitStops: 5, maxPitStops } }), makeEvidence([R_CELL()]), thresholds);
    expect(failure()).toEqual({
      ok: false,
      error: { code: "limit-cannot-be-met", limit: "minPitStops", constraint: "stints", message: "Race cannot finish within maxPitStops=null: minimum 5 further stops cannot fit" },
    });
    expect(failure(5)).toEqual({
      ok: false,
      error: { code: "limit-cannot-be-met", limit: "minPitStops", constraint: "laps", message: "Race cannot schedule minPitStops=5: only 2 stops fit in the remaining distance" },
    });
  });

  test("a measured plan is recommended over a low-confidence plan that is faster by less than the margin", () => {
    const evidence = makeEvidence([R_CELL(), SOFT_CELL({ baseLapSeconds: 89.449, laps: 5, validLaps: 5 })]);
    const [recommended, faster] = optimizeRacePlan(makeInput({ totalLaps: 12 }), evidence, thresholds);
    expect(recommended!.label).toBe("0 stops · Medium");
    expect(recommended!.tags).toEqual(["recommended"]);
    expect(faster!.label).toBe("0 stops · Soft");
    expect(faster!.tags).toEqual(["fastest", "fewest-stops"]);
    expect(faster!.deltaSeconds).toBeCloseTo(-0.012, 6);
  });

  test("one offered plan has another stop count when the fastest four share one", () => {
    const names = ["Soft A", "Soft B", "Soft C", "Soft D", "Soft E"];
    const evidence = makeEvidence(names.map((name, index) => cell(name, "dry", 90 + index / 10)));
    const wearPerLap = Object.fromEntries(names.map((name) => [name, 0.01]));
    const plans = optimizeRacePlan(makeInput({ totalLaps: 12, wearPerLap }), evidence, thresholds);
    expect(plans.slice(0, 3).map((plan) => plan.label)).toEqual(["0 stops · Soft A", "0 stops · Soft B", "0 stops · Soft C"]);
    expect(plans.map((plan) => plan.projection.stops)).toEqual([0, 0, 0, 1]);
  });
});

describe("optimizeRacePlan live search", () => {
  const LIVE_WEAR = { Soft: 0.02, Medium: 0.012, Hard: 0.007, Wet: 0.01, Inter: 0.012 };
  const FAR_DAMP = [{ minutesFromNow: 1e9, wetness: "damp" as const }];

  const liveState = (overrides: Partial<OptimizeRacePlanState> = {}): OptimizeRacePlanState => ({
    lap: 4,
    completedLaps: 4,
    fuel: 10,
    wear: [0.05, 0.04, 0.04, 0.03],
    compounds: ["Medium", "Medium", "Medium", "Medium"],
    tyreAgeLaps: [4, 4, 4, 4],
    stopsMade: 0,
    damage: null,
    ...overrides,
  });

  const countedRun = (input: OptimizeRacePlanInput, evidence: PaceEvidence, state: OptimizeRacePlanState | null, forecast?: typeof FAR_DAMP) => {
    let work = 0;
    const counting = (compound: string) => {
      work++;
      return thresholds(compound);
    };
    return { result: optimizeRacePlanResult(input, evidence, counting, forecast, undefined, state), work };
  };

  test("a live race already past its maximum still plans the fewest stops that finish", () => {
    const plans = optimizeRacePlan(makeInput({ overrides: { maxPitStops: 1 } }), makeEvidence([R_CELL()]), thresholds, null, undefined, liveState({ stopsMade: 2 }));
    expect(plans.map((plan) => plan.projection.stops)).toEqual([2]);
  });

  test("a live state with only a lap takes compound, wear, age and fuel from the plan", () => {
    const stint = (endLap: number, startFuel: number, compound: string): OptimizeRacePlanInput["stints"][number] => ({
      endLap, startFuel, compounds: [compound, compound, compound, compound], sourceSessionId: null, sourceStintId: null,
    });
    const input = makeInput({ stints: [stint(20, 20, "Medium"), stint(60, 32, "Soft")] });
    const run = (state: OptimizeRacePlanState) => optimizeRacePlan(input, makeEvidence([R_CELL(), SOFT_CELL({ fuelSlope: 0.03 })]), thresholds, null, undefined, state);
    const plans = run({ lap: 25 });
    expect(plans.length).toBeGreaterThan(0);
    for (const plan of plans) expect(plan.stints[0]!.compounds).toEqual(["Soft", "Soft", "Soft", "Soft"]);
    expect(plans).toEqual(run({ lap: 25, compounds: ["Soft", "Soft", "Soft", "Soft"], wear: [0.1, 0.1, 0.1, 0.1], tyreAgeLaps: [5, 5, 5, 5], fuel: 27 }));
  });

  test("without refuelling, unknown live fuel is what a full tank has left", () => {
    const run = (fuelCapacity: number) => optimizeRacePlanResult(
      makeInput({ gameId: "f1-2025", totalLaps: 24, fuelCapacity, wearPerLap: LIVE_WEAR, overrides: { minPitStops: 0 } }),
      makeEvidence([R_CELL()]), thresholds, null, undefined, liveState({ fuel: null }),
    );
    expect(run(24).ok).toBe(true);
    expect(run(23)).toMatchObject({ ok: false, error: { code: "no-feasible-plan", constraint: "fuel" } });
  });

  /** A damp sample far beyond the flag changes no lap, but forces the search to try every compound order. */
  const compareWithFullSearch = (input: OptimizeRacePlanInput, cells: PaceCell[], pitTime: Partial<PitTimeModel>, state: OptimizeRacePlanState | null) => {
    const evidence = makeEvidence([...cells, ...cells.map((entry) => ({ ...entry, wetness: "damp" as const, baseLapSeconds: entry.baseLapSeconds + 5 }))], pitTime);
    const pruned = countedRun(input, evidence, state);
    const full = countedRun(input, evidence, state, FAR_DAMP);
    expect(full.result.ok).toBe(true);
    expect(pruned.result).toEqual(full.result);
    return { pruned: pruned.work, full: full.work };
  };

  const dryCells = [
    cell("Soft", "dry", 88, { wearSlope: 14, fuelSlope: 0.03 }),
    cell("Medium", "dry", 88.6, { wearSlope: 11, fuelSlope: 0.03 }),
    cell("Hard", "dry", 89.3, { wearSlope: 9, fuelSlope: 0.03, validLaps: 3 }),
  ];
  const damage = { damaged: true, status: "measured" as const, costSecondsPerLap: 1.2, costStandardError: 0.1, repairSeconds: 8 };

  for (const tyreChangeSeconds of [0, 3]) {
    for (const serviceComposition of ["sum", "max"] as const) {
      for (const damaged of [false, true]) {
        test(`matches the full search with ${tyreChangeSeconds} s tyre time, ${serviceComposition} service${damaged ? " and damage" : ""}`, () => {
          const pitTime = { tyreChangeSeconds, serviceComposition, fuelSecondsPerUnit: 0.4 };
          const state = liveState({ damage: damaged ? damage : null });
          let pruned = 0;
          let full = 0;
          for (const overrides of [{}, { minPitStops: 2, maxPitStops: 3 }, { raceLength: { mode: "time" as const, durationSeconds: 1700 } }]) {
            const work = compareWithFullSearch(makeInput({ totalLaps: 24, fuelCapacity: 10, wearPerLap: LIVE_WEAR, overrides }), dryCells, pitTime, state);
            pruned += work.pruned;
            full += work.full;
          }
          expect(pruned).toBeLessThan(full);
        });
      }
    }
  }

  test("matches the full search on a wet track where only some compounds are legal", () => {
    const cells = [cell("Wet", "wet", 100, { fuelSlope: 0.02 }), cell("Inter", "wet", 99, { wearSlope: 16 }), cell("Medium", "wet", 97)];
    const state = liveState({ compounds: ["Wet", "Wet", "Wet", "Wet"] });
    compareWithFullSearch(makeInput({ totalLaps: 24, fuelCapacity: 10, weather: "wet", wearPerLap: LIVE_WEAR }), cells, { tyreChangeSeconds: 2, fuelSecondsPerUnit: 0.2 }, state);
  });

  test("matches the full search without refuelling when compounds burn fuel time differently", () => {
    const cells = dryCells.map((entry, index) => ({ ...entry, fuelSlope: [0.05, 0.02, 0.09][index]! }));
    const input = makeInput({ gameId: "f1-2025", totalLaps: 24, fuelCapacity: 40, wearPerLap: LIVE_WEAR, overrides: { minPitStops: 1, maxPitStops: 4 } });
    compareWithFullSearch(input, cells, { tyreChangeSeconds: 2 }, liveState({ fuel: 30 }));
  });

  test("matches the full search when fitted slopes are negative", () => {
    const cells = dryCells.map((entry) => ({ ...entry, wearSlope: -6, fuelSlope: -0.01 }));
    compareWithFullSearch(makeInput({ totalLaps: 24, fuelCapacity: 10, wearPerLap: LIVE_WEAR }), cells, { tyreChangeSeconds: 3, fuelSecondsPerUnit: 0.4 }, liveState());
  });

  test("matches the full search before the start with any starting compound", () => {
    compareWithFullSearch(makeInput({ totalLaps: 20, fuelCapacity: 10, wearPerLap: LIVE_WEAR }), dryCells, { tyreChangeSeconds: 3, fuelSecondsPerUnit: 0.4 }, null);
  });

  test("a live race needing six more stops stays far below the number of compound orders", () => {
    const wearPerLap = { Soft: 0.007, Medium: 0.005, Hard: 0.004 };
    const input = makeInput({ totalLaps: 60, fuelCapacity: 8, wearPerLap });
    for (const [tyreChangeSeconds, budget] of [[0, 20_000], [3, 200_000]] as const) {
      const { result, work } = countedRun(input, makeEvidence(dryCells, { tyreChangeSeconds, fuelSecondsPerUnit: 0.4 }), liveState({ fuel: 8 }));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(Math.min(...result.plans.map((plan) => plan.projection.stops))).toBe(6);
      expect(work).toBeLessThan(budget);
    }
  });
});

describe("optimizeRacePlan performance C14", () => {
  test("finishes 100 laps with 4 compounds within 50 ms", () => {
    const compounds = ["Soft", "Medium", "Hard", "Inter"];
    const cells = compounds.map((compound, index) => cell(compound, "dry", 88 + index, { laps: 100, validLaps: 100 }));
    const input = makeInput({
      totalLaps: 100,
      fuelCapacity: 60,
      wearPerLap: { Soft: 0.02, Medium: 0.015, Hard: 0.01, Inter: 0.01 },
      stints: [{
        endLap: 100,
        startFuel: null,
        compounds: ["Medium", "Medium", "Medium", "Medium"],
        sourceSessionId: null,
        sourceStintId: null,
      }],
    });
    const evidence = makeEvidence(cells);
    // Best of three: shared CI runners can stall a single sample past the budget.
    const elapsed = Math.min(...[0, 1, 2].map(() => {
      const start = performance.now();
      expect(optimizeRacePlan(input, evidence, thresholds).length).toBeGreaterThan(0);
      return performance.now() - start;
    }));
    expect(elapsed).toBeLessThan(50);
  });
});

describe("defaultMinPitStops pit window rule", () => {
  test("F1 follows the sim's pit window, else lap count", () => {
    expect(defaultMinPitStops("f1-2025", 50, 22)).toBe(1);
    expect(defaultMinPitStops("f1-2025", 50, 0)).toBe(0);
    expect(defaultMinPitStops("f1-2025", 5)).toBe(0);
    expect(defaultMinPitStops("f1-2025", 5, null)).toBe(0);
    expect(defaultMinPitStops("f1-2025", 20)).toBe(1);
    expect(defaultMinPitStops("acc", 60, 22)).toBe(0);
  });
});
