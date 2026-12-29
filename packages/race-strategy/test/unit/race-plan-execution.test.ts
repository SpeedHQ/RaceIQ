import { describe, expect, test } from "bun:test";
import { RacePlanSchema, type RacePlan } from "@raceiq/shared/racing/strategy/race-plan";
import { PitLaneEntrySchema, type PaceEvidence, type PitLaneEntry, type PitStopRecord, type RacePlanExecution } from "@raceiq/shared/racing/strategy/race-time-strategy";
import {
  boxSuggestionFor,
  createLapTaskQueue,
  evaluatePlanRemaining,
  evaluateRecalculationOffer,
  matchStopSchedule,
  planInfeasibleForWetness,
  reanchorPlanOnSwitch,
  skippedStopAt,
  stopLimitExceeded,
  stopServiceFromVisit,
  tyreVerdict,
} from "@raceiq/race-strategy-core/server/race-plan-execution";
import { fitPaceCells, withFittedCompoundCell, type PaceFitLap } from "@raceiq/race-strategy-core/server/pace-evidence";
import type { PitServiceEvidence } from "@raceiq/race-strategy-core/server/strategy-context";

const NOW = "2026-01-01T00:00:00.000Z";
const four = <T>(value: T) => [value, value, value, value] as [T, T, T, T];

function makePlan(options: { maxPitStops?: number | null; compounds?: [string | null, string | null, string | null, string | null] } = {}): RacePlan {
  const compounds = options.compounds ?? four("Medium");
  const stint = (endLap: number) => ({ endLap, startFuel: null, compounds, sourceSessionId: null, sourceStintId: null, evidence: null });
  return RacePlanSchema.parse({
    id: "plan-1",
    name: "S1",
    gameId: "acc",
    carId: "car",
    trackId: "track",
    pi: null,
    totalLaps: 60,
    raceLength: { mode: "laps" },
    weather: "any",
    fuelUnit: "L",
    notes: "",
    generation: null,
    ...(options.maxPitStops === undefined ? {} : { maxPitStops: options.maxPitStops }),
    stints: [stint(20), stint(40), stint(60)],
    createdAt: NOW,
    updatedAt: NOW,
    projection: null,
    derivedFrom: null,
  });
}

function makeExecution(options: { stops?: number; currentPlanStintIndex?: number; remainingStopLaps?: number[] } = {}): RacePlanExecution {
  return {
    sessionId: 1,
    planId: "plan-1",
    originalPlanId: "plan-1",
    replacement: null,
    planUpdatedAt: NOW,
    executionRevision: 1,
    currentPlanStintIndex: options.currentPlanStintIndex ?? 0,
    stops: Array.from({ length: options.stops ?? 0 }, () => ({} as PitStopRecord)),
    active: "planned",
    activeFeasible: true,
    stopLimitExceeded: false,
    pitLaneEntries: [],
    damage: null,
    remainingStopLaps: options.remainingStopLaps ?? [20, 40],
    liveFinishLap: null,
    recalculated: null,
    boxSuggestion: null,
  };
}

function visit(overrides: Partial<PitServiceEvidence> = {}): PitServiceEvidence {
  return {
    entryLap: 10,
    fuelAdded: null,
    tyresChanged: [false, false, false, false],
    compounds: four("Medium"),
    energyAdded: null,
    stationarySeconds: 0,
    penaltySeconds: null,
    pitSignal: true,
    ...overrides,
  };
}

describe("live race plan execution", () => {
  test("L1/C7 stop on lap 20 four tyres is on-plan and leaves lap 40", () => {
    const plan = makePlan();
    const match = matchStopSchedule(plan, [20, 40], 0, 20);
    expect(match).toEqual({ plannedLap: 20, diff: 0, nextIndex: 1, reason: null, extra: false });
    expect([20, 40].slice(1).map((lap) => lap + (match.diff ?? 0))).toEqual([40]);
    expect(stopServiceFromVisit(visit({ entryLap: 20, fuelAdded: 80, tyresChanged: four(true) })).kind).toBe("pit-stop");
  });

  test("L2/C7 one-lap-late stop re-anchors remaining stops by +1", () => {
    const plan = makePlan();
    const match = matchStopSchedule(plan, [20, 40], 0, 21);
    expect(match.reason).toBeNull();
    expect(match.diff).toBe(1);
    expect([20, 40].slice(1).map((lap) => lap + (match.diff ?? 0))).toEqual([41]);
  });

  test("L3/C8 early stop reports early-stop", () => {
    const match = matchStopSchedule(makePlan(), [20, 40], 0, 14);
    expect(match).toEqual({ plannedLap: 20, diff: -6, nextIndex: 1, reason: "early-stop", extra: false });
  });

  test("L4/C8 skipped stop is detected after the planned lap passes", () => {
    expect(skippedStopAt([20, 40], 20)).toBe(false);
    expect(skippedStopAt([20, 40], 21)).toBe(true);
    expect(skippedStopAt([], 21)).toBe(false);
  });

  test("L5/C8 extra stop has no planned lap and maps to final stint", () => {
    const match = matchStopSchedule(makePlan(), [], 2, 50);
    expect(match.plannedLap).toBeNull();
    expect(match.reason).toBe("extra-stop");
    expect(match.nextIndex).toBe(2);
    expect(match.extra).toBe(true);
  });

  test("L6/C8 fuel-only stop with fresh-tyre plan marks every wheel change off-plan", () => {
    const verdict = tyreVerdict({ fuelAdded: 40, tyresChanged: four(false), energyAdded: null }, four("Medium"), makePlan(), 1, "acc");
    expect(verdict.map((wheel) => wheel.change)).toEqual(["off-plan", "off-plan", "off-plan", "off-plan"]);
    const match = matchStopSchedule(makePlan(), [20, 40], 0, 20);
    expect(match.reason ?? "tyres").toBe("tyres");
  });

  test("L7/L15 drive-through and stop-go are pit-lane entries, not stops", () => {
    const driveThrough = stopServiceFromVisit(visit({ entryLap: 10, pitSignal: true, stationarySeconds: 0 }));
    expect(driveThrough).toEqual({ kind: "drive-through", hasService: false });
    const stopGo = stopServiceFromVisit(visit({ entryLap: 10, pitSignal: true, stationarySeconds: 10 }));
    expect(stopGo).toEqual({ kind: "stop-go", hasService: false });
    expect(visit({ stationarySeconds: 10 }).tyresChanged).toEqual([false, false, false, false]);
  });

  test("L8/C10 dry plan is infeasible in wet, wet-tyre plan is feasible", () => {
    const execution = makeExecution({ currentPlanStintIndex: 1, remainingStopLaps: [40] });
    expect(planInfeasibleForWetness(makePlan(), execution, "acc", "wet")).toBe(true);
    expect(planInfeasibleForWetness(makePlan({ compounds: four("Wet") }), execution, "acc", "wet")).toBe(false);
    expect(planInfeasibleForWetness(makePlan(), execution, "acc", "unknown")).toBe(false);
  });

  test("L9/C11 margin gate and hysteresis govern recalculation offers and box suggestions", () => {
    expect(evaluateRecalculationOffer(5, 10, false)).toBe(false);
    expect(evaluateRecalculationOffer(10, 10, false)).toBe(false);
    expect(evaluateRecalculationOffer(10.1, 10, false)).toBe(true);
    expect(evaluateRecalculationOffer(0.1, 10, true)).toBe(true);
    expect(evaluateRecalculationOffer(0, 10, true)).toBe(false);
    expect(boxSuggestionFor(24, 30, 7.5)).toEqual({ lap: 24, gainSeconds: 7.5 });
    expect(boxSuggestionFor(30, 30, 7.5)).toBeNull();
    expect(boxSuggestionFor(30, null, 0)).toEqual({ lap: 30, gainSeconds: 0 });
  });

  test("the time left on the current plan counts a tyre change once, and only at stops that change tyres", () => {
    const lapSeconds = 100;
    const evidence: PaceEvidence = {
      cells: [{ compound: "Medium", wetness: "dry", baseLapSeconds: lapSeconds, wearSlope: 0, fuelSlope: 0 } as PaceEvidence["cells"][number]],
      pitTime: {
        inLapLossSeconds: 8, outLapLossSeconds: 12, laneLossSeconds: 20, serviceBaseSeconds: 5, fuelSecondsPerUnit: 0, tyreChangeSeconds: 4,
        energySecondsPerFraction: 0, serviceComposition: "sum", standardError: 0, stops: 0, source: "settings",
      },
      asOf: NOW, backfill: { pending: 0, done: true },
    };
    const state = { fuel: null, wear: four(null), fittedCompounds: four("Medium"), tyreAgeLaps: four(null), wetness: "dry" as const };
    const plan = makePlan();
    const secondsAtStops = (changesTyres: [boolean, boolean]) => evaluatePlanRemaining({
      ...plan,
      stints: [plan.stints[0]!, { ...plan.stints[1]!, changeTires: changesTyres[0] }, { ...plan.stints[2]!, changeTires: changesTyres[1] }],
    }, makeExecution(), state, 15, evidence, { fuelPerLap: null, wearPerLap: 0, energyPerLap: null, fuelReserve: 0 })! - 45 * lapSeconds;
    expect(secondsAtStops([true, true])).toBe(2 * (20 + 5 + 4));
    expect(secondsAtStops([true, false])).toBe(2 * (20 + 5) + 4);
    expect(secondsAtStops([false, false])).toBe(2 * (20 + 5));
  });

  test("the time left on the current plan prices the fuel and energy each stop adds", () => {
    const lapSeconds = 100;
    const evidence = (serviceComposition: "sum" | "max", fuelSlope = 0): PaceEvidence => ({
      cells: [{ compound: "Medium", wetness: "dry", baseLapSeconds: lapSeconds, wearSlope: 0, fuelSlope } as PaceEvidence["cells"][number]],
      pitTime: {
        inLapLossSeconds: 8, outLapLossSeconds: 12, laneLossSeconds: 20, serviceBaseSeconds: 5, fuelSecondsPerUnit: 0.5, tyreChangeSeconds: 4,
        energySecondsPerFraction: 60, serviceComposition, standardError: 0, stops: 0, source: "settings",
      },
      asOf: NOW, backfill: { pending: 0, done: true },
    });
    const state = { fuel: 15, wear: four(null), fittedCompounds: four("Medium"), tyreAgeLaps: four(null), wetness: "dry" as const };
    const secondsAdded = (gameId: "lmu" | "f1-2025", priced: PaceEvidence, energyPerLap: number | null) =>
      evaluatePlanRemaining({ ...makePlan(), gameId }, makeExecution(), state, 15, priced, { fuelPerLap: 3, wearPerLap: 0, energyPerLap, fuelReserve: 2 })! - 45 * lapSeconds;
    const twoTyreStops = 2 * (20 + 5 + 4);
    const refuelling = 40 * 3 * 0.5;
    expect(secondsAdded("lmu", evidence("sum"), 0.025)).toBeCloseTo(twoTyreStops + refuelling + 40 * 0.025 * 60);
    expect(secondsAdded("lmu", evidence("max"), null)).toBeCloseTo(2 * (20 + 5) + refuelling);
    expect(secondsAdded("f1-2025", evidence("sum"), null)).toBeCloseTo(twoTyreStops);
    const fuelCarried = 15 + 12 + 9 + 6 + 3 + 2 * (20 * 2 + 3 * (20 * 21) / 2);
    expect(secondsAdded("lmu", evidence("sum", 0.01), null)).toBeCloseTo(twoTyreStops + refuelling + 0.01 * fuelCarried);
  });

  test("L12/C12 switching back to the original plan re-anchors from actual stops", async () => {
    const plan = makePlan();
    const execution: RacePlanExecution = {
      ...makeExecution({ stops: 1, currentPlanStintIndex: 1, remainingStopLaps: [37] }),
      active: "planned",
      stops: [{ lap: 14 } as PitStopRecord],
      replacement: { planId: "replacement", lap: 14, reason: "early-stop" },
    };
    const next = await reanchorPlanOnSwitch(plan, execution);
    expect(next.planId).toBe(plan.id);
    expect(next.active).toBe("re-anchored");
    expect(next.remainingStopLaps).toEqual([34]);
    expect(next.replacement).toEqual(execution.replacement);
  });

  test("L14/C16 max pit stops is checked against stops made plus future stops", () => {
    const plan = makePlan({ maxPitStops: 2 });
    expect(stopLimitExceeded(plan, makeExecution({ stops: 1 }), 1)).toBe(false);
    expect(stopLimitExceeded(plan, makeExecution({ stops: 2 }), 1)).toBe(true);
    expect(stopLimitExceeded(makePlan(), makeExecution({ stops: 5 }), 5)).toBe(false);
  });

  test("L16/C15 fuel stop without wear drop flags expected tyre change off-plan; low-wear lap 1 is not checked", () => {
    const offPlan = tyreVerdict({ fuelAdded: 40, tyresChanged: four(false), energyAdded: null }, four("Medium"), makePlan(), 1, "acc");
    expect(offPlan.map((wheel) => wheel.change)).toEqual(["off-plan", "off-plan", "off-plan", "off-plan"]);
    const notChecked = tyreVerdict({ fuelAdded: 40, tyresChanged: four(null), energyAdded: null }, four("Medium"), makePlan(), 1, "acc");
    expect(notChecked.map((wheel) => wheel.change)).toEqual(["not-checked", "not-checked", "not-checked", "not-checked"]);
    expect(notChecked.map((wheel) => wheel.compound)).toEqual(["match", "match", "match", "match"]);
  });

  test("C15 partial tyre change and compound mismatch are evaluated per wheel", () => {
    const verdict = tyreVerdict(
      { fuelAdded: 40, tyresChanged: [true, true, false, false], energyAdded: null },
      ["Soft", "Soft", "Medium", "Medium"],
      makePlan(),
      1,
      "acc",
    );
    expect(verdict.map((wheel) => wheel.change)).toEqual(["match", "match", "off-plan", "off-plan"]);
    expect(verdict.map((wheel) => wheel.compound)).toEqual(["off-plan", "off-plan", "match", "match"]);
    expect(tyreVerdict({ fuelAdded: 40, tyresChanged: four(true), energyAdded: null }, four("Soft"), makePlan(), 1, "fm-2023").map((wheel) => wheel.compound)).toEqual(["not-checked", "not-checked", "not-checked", "not-checked"]);
  });

  test("C21 pit-lane penaltySeconds is retained separately on the entry schema", () => {
    const entry: PitLaneEntry = { lap: 10, kind: "pit-stop", stationarySeconds: 5, lossSeconds: null, stopOrdinal: 1, penaltySeconds: 3 };
    expect(PitLaneEntrySchema.parse(entry)).toEqual(entry);
    expect(PitLaneEntrySchema.parse({ ...entry, penaltySeconds: undefined }).lossSeconds).toBeNull();
  });

  test("P3 queue runs every lap in order and optimises only the newest of a burst", async () => {
    const seen: [number, boolean][] = [];
    const queue = createLapTaskQueue(async (lap: number, latest) => {
      seen.push([lap, latest]);
      await Promise.resolve();
    });
    await Promise.all([queue.push(1), queue.push(2), queue.push(3), queue.flush()]);
    expect(seen).toEqual([[1, false], [2, false], [3, true]]);
  });

  test("a burst settles once, for the newest lap, even when that lap fails", async () => {
    const settled: [number, string | undefined][] = [];
    const queue = createLapTaskQueue(async (lap: number) => {
      if (lap === 3) throw new Error("lap failed");
      return `lap-${lap}`;
    }, async (lap, result) => {
      settled.push([lap, result]);
    });
    const laps = [queue.push(1), queue.push(2), queue.push(3)];
    await queue.flush().catch(() => undefined);
    await Promise.all(laps);
    expect(settled).toEqual([[3, undefined]]);
  });

  test("a lap queued while another runs takes over its settle", async () => {
    const settled: [number, string | undefined][] = [];
    const later: Promise<void>[] = [];
    const queue = createLapTaskQueue(async (lap: number) => {
      if (lap === 1) later.push(queue.push(2));
      return `lap-${lap}`;
    }, async (lap, result) => {
      settled.push([lap, result]);
    });
    await queue.push(1);
    await Promise.all(later);
    expect(settled).toEqual([[2, "lap-2"]]);
  });
});

describe("fitted compound pace fallback", () => {
  const lap = (compound: string, wetness: PaceFitLap["wetness"], lapSeconds: number, index: number): PaceFitLap => ({
    sessionId: 1,
    lapSeconds,
    valid: true,
    classification: "pace",
    compounds: four(compound),
    wetness,
    fuelStart: null,
    wearStart: null,
    recordedAt: NOW,
    damaged: false,
    status: "ok",
  });
  const evidenceFrom = (laps: PaceFitLap[]) => ({
    cells: fitPaceCells(laps, { now: new Date(NOW) }),
    pitTime: {} as never,
    asOf: NOW,
    backfill: { pending: 0, done: true },
  });
  const dryHistory = Array.from({ length: 6 }, (_, index) => lap("Dry", "dry", 80, index));

  test("borrows the same-weather cell with the most laps at low confidence when the fitted compound has no cell and no live laps", () => {
    const evidence = evidenceFrom(dryHistory);
    const result = withFittedCompoundCell(evidence, [], "dry_compound", "dry");
    expect(result.cells).toHaveLength(2);
    expect(result.cells[1]).toEqual({ ...evidence.cells[0]!, compound: "dry_compound", wetness: "dry", confidence: "low" });
    expect(result.cells[1]!.baseLapSeconds).toBe(80);
  });

  test("builds the fitted compound cell from at least two clean live laps", () => {
    const live = [lap("dry_compound", "dry", 70, 0), lap("dry_compound", "dry", 70, 1)];
    const result = withFittedCompoundCell(evidenceFrom(dryHistory), live, "dry_compound", "dry");
    const cell = result.cells.find((candidate) => candidate.compound === "dry_compound")!;
    expect(cell.baseLapSeconds).toBe(70);
    expect(cell.validLaps).toBe(2);
  });

  test("a single live lap is not enough and the borrowed cell is used", () => {
    const result = withFittedCompoundCell(evidenceFrom(dryHistory), [lap("dry_compound", "dry", 70, 0)], "dry_compound", "dry");
    expect(result.cells.find((candidate) => candidate.compound === "dry_compound")!.baseLapSeconds).toBe(80);
  });

  test("leaves evidence untouched when only the other weather category has cells", () => {
    const evidence = evidenceFrom(Array.from({ length: 6 }, (_, index) => lap("Wet", "wet", 95, index)));
    expect(withFittedCompoundCell(evidence, [], "dry_compound", "dry")).toBe(evidence);
  });

  test("leaves evidence untouched when the fitted compound already has a cell", () => {
    const evidence = evidenceFrom(dryHistory);
    expect(withFittedCompoundCell(evidence, [], "dry", "dry")).toBe(evidence);
  });
});
