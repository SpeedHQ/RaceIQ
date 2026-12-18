import { describe, expect, test } from "bun:test";
import {
  RacePlanDraftSchema,
  RacePlanInputSchema,
  RacePlanSchema,
  type RacePlanStintInput,
} from "@raceiq/race-strategy-core/contracts/race-plan";
import {
  compoundClass,
  compoundFeasibleForWetness,
  defaultMinPitStops,
  f1TwoCompoundRuleApplies,
  meetsF1TwoCompoundRule,
  supportsRaceRefueling,
  weatherCategoryForWetness,
} from "@raceiq/race-strategy-core/contracts/race-rules";
import { measurePitStop } from "@raceiq/race-strategy-core/server/pit-stop-measurement";

const compound = (name: string | null) => [name, name, name, name] as [string | null, string | null, string | null, string | null];

const inputStint: RacePlanStintInput = {
  endLap: 60,
  startFuel: 30,
  compounds: compound("Medium"),
  sourceSessionId: 1,
  sourceStintId: "stint-1",
};

const oldStint = { ...inputStint, evidence: null };

const inputFields = {
  name: "Old saved plan",
  gameId: "acc" as const,
  carId: "car",
  trackId: "track",
  pi: 500,
  totalLaps: 60,
  fuelUnit: "L" as const,
  notes: "",
  stints: [inputStint],
};

describe("race-time strategy contract", () => {
  test("old saved plans without the new optional fields still parse", () => {
    const parsed = RacePlanSchema.parse({
      ...inputFields,
      id: "plan-1",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      stints: [oldStint],
    });
    expect(parsed.minPitStops).toBeUndefined();
    expect(parsed.maxPitStops).toBeUndefined();
    expect(parsed.stints[0]!.expectedConditions).toBeUndefined();
    expect(parsed.projection).toBeUndefined();
    expect(parsed.derivedFrom).toBeUndefined();
  });

  test("new optional fields parse and min above max is rejected at the field", () => {
    const parsed = RacePlanSchema.parse({
      ...inputFields,
      id: "plan-2",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      minPitStops: 1,
      maxPitStops: 2,
      stints: [{ ...oldStint, expectedConditions: "wet" }],
      projection: {
        raceSeconds: 5507,
        laps: 60,
        stops: 2,
        pitSeconds: 50,
        marginSeconds: 1.6,
        confidence: "measured",
        basis: "race-time",
      },
      derivedFrom: { planId: "plan-1", sessionId: 1, lap: 14, reason: "early-stop" },
    });
    expect(parsed.minPitStops).toBe(1);
    expect(parsed.maxPitStops).toBe(2);
    expect(parsed.stints[0]!.expectedConditions).toBe("wet");
    expect(parsed.projection?.raceSeconds).toBe(5507);
    expect(parsed.derivedFrom?.reason).toBe("early-stop");

    const badInput = RacePlanInputSchema.safeParse({ ...inputFields, minPitStops: 2, maxPitStops: 1 });
    expect(badInput.success).toBe(false);
    if (!badInput.success) {
      expect(badInput.error.issues.some((issue) => issue.path.join(".") === "minPitStops")).toBe(true);
    }
    const badDraft = RacePlanDraftSchema.safeParse({ ...inputFields, minPitStops: 2, maxPitStops: 1 });
    expect(badDraft.success).toBe(false);
    if (!badDraft.success) {
      expect(badDraft.error.issues.some((issue) => issue.path.join(".") === "minPitStops")).toBe(true);
    }
  });
});

describe("race rules", () => {
  test("compound classes map dry, inter, wet and unknown", () => {
    expect(compoundClass("acc", "dry_compound")).toBe("dry");
    expect(compoundClass("acc", "wet_compound")).toBe("wet");
    expect(compoundClass("f1-2025", "soft")).toBe("dry");
    expect(compoundClass("f1-2025", "intermediate")).toBe("inter");
    expect(compoundClass("f1-2025", "wet")).toBe("wet");
    expect(compoundClass("fm-2023", null)).toBe("unknown");
    expect(compoundClass("iracing", "unknown")).toBe("unknown");
    expect(compoundFeasibleForWetness("acc", "Medium", "wet")).toBe(false);
    expect(compoundFeasibleForWetness("acc", "Wet", "dry")).toBe(false);
    expect(compoundFeasibleForWetness("acc", "Medium", "damp")).toBe(true);
    expect(compoundFeasibleForWetness("acc", "Medium", "unknown")).toBe(true);
  });

  test("F1 refuelling, two-compound rule and default minimum pit stops", () => {
    expect(supportsRaceRefueling("f1-2025")).toBe(false);
    expect(supportsRaceRefueling("acc")).toBe(true);
    expect(f1TwoCompoundRuleApplies("f1-2025", 1)).toBe(true);
    expect(f1TwoCompoundRuleApplies("f1-2025", 0)).toBe(false);
    expect(f1TwoCompoundRuleApplies("acc", 1)).toBe(false);
    expect(meetsF1TwoCompoundRule("f1-2025", 1, [{ compounds: compound("Soft") }, { compounds: compound("Soft") }])).toBe(false);
    expect(meetsF1TwoCompoundRule("f1-2025", 1, [{ compounds: compound("Soft") }, { compounds: compound("Medium") }])).toBe(true);
    expect(meetsF1TwoCompoundRule("f1-2025", 1, [{ compounds: compound("Soft") }, { compounds: compound("Wet") }])).toBe(true);
    expect(meetsF1TwoCompoundRule("f1-2025", 0, [{ compounds: compound("Soft") }])).toBe(true);
    expect(defaultMinPitStops("f1-2025", 5)).toBe(0);
    expect(defaultMinPitStops("f1-2025", 6)).toBe(1);
    expect(defaultMinPitStops("acc", 60)).toBe(0);
  });

  test("wetness buckets project onto existing weather categories", () => {
    expect(weatherCategoryForWetness("dry")).toBe("dry");
    expect(weatherCategoryForWetness("damp")).toBe("wet");
    expect(weatherCategoryForWetness("wet")).toBe("wet");
    expect(weatherCategoryForWetness("very-wet")).toBe("wet");
    expect(weatherCategoryForWetness("unknown")).toBe("unknown");
  });
});

describe("S8 pit stop measurement", () => {
  test("measures in-lap, out-lap and total loss including stationary time in the out-lap", () => {
    const measured = measurePitStop({
      inLapSeconds: 98,
      outLapSeconds: 107,
      cleanStintLapSeconds: [90, 90, 90],
      stationarySeconds: 5,
      stationaryIn: "out-lap",
    });
    expect(measured).toEqual({
      referenceLapSeconds: 90,
      referenceSource: "stint-median",
      inLapSeconds: 98,
      outLapSeconds: 107,
      inLapLossSeconds: 8,
      outLapLossSeconds: 17,
      stationarySeconds: 5,
      stationaryIn: "out-lap",
      totalLossSeconds: 25,
    });
  });

  test("uses the pace model when fewer than three clean laps exist", () => {
    const measured = measurePitStop({
      inLapSeconds: 98,
      outLapSeconds: 107,
      cleanStintLapSeconds: [90, 90],
      paceModelLapSeconds: 90,
      stationarySeconds: 5,
      stationaryIn: "out-lap",
    });
    expect(measured?.referenceSource).toBe("pace-model");
    expect(measured?.referenceLapSeconds).toBe(90);
  });
});
