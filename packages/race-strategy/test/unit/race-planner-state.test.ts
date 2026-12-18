import { describe, expect, test } from "bun:test";
import type { RacePlan } from "@raceiq/race-strategy-core/contracts/race-plan";
import type { AdaptivePitWindow, AdherenceResource, StrategyAdherenceModel } from "@raceiq/race-strategy-core/contracts/strategy-adherence";
import type { StrategyFuelUnit } from "@raceiq/shared/racing/live/strategy";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import { deriveRacePlannerState } from "../../ui/race-planner-state";

const rate = (value: number, unit: "L/lap" | "wearFraction/lap") => ({ value, unit, eligibleLaps: 10, source: "history" as const, provisional: false, unavailableReason: null });
const compounds: StintSummary["compounds"] = ["medium", "medium", "medium", "medium"];
const evidence: StintSummary = {
  id: "stint", sessionId: 7, driverKey: "driver", ordinal: 1, status: "completed", gameId: "acc", trackId: "track", carId: "car", pi: null,
  compounds,
  compatibility: { fuelSemanticVersion: "fuel-v1", tireSemanticVersions: ["t", "t", "t", "t"], setupKey: null, conditions: { weather: null, airTemperatureC: null, trackTemperatureC: null } },
  startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:20:00Z", firstLapNumber: 1, lastLapNumber: 10, boundary: { reason: "pit", confidence: "observed" }, completedLaps: 10,
  fuel: rate(2, "L/lap"), tires: [0, 1, 2, 3].map(() => rate(0.02, "wearFraction/lap")) as StintSummary["tires"],
  measuredFuelUsed: 20, fuelUnit: "L", fuelCoverage: "complete", averageLapSeconds: 90, paceLaps: 10, exclusions: [], algorithmVersion: "v1", revision: 1,
};
const plan: RacePlan = {
  id: "plan", name: "p", gameId: "acc", carId: "car", trackId: "track", pi: null, totalLaps: 20, raceLength: { mode: "laps" }, fuelUnit: "L", notes: "",
  generation: { fuelCapacity: 40, fuelReserve: 2, energyReserveFraction: 0, safetyMarginFraction: 0 },
  stints: [10, 20].map((endLap) => ({ endLap, startFuel: 22, compounds, sourceSessionId: 7, sourceStintId: "stint", evidence })),
  createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
};
const resource: AdherenceResource = { state: "within", basis: "measured", plannedRate: 3, thresholdRate: 3.2, observedRate: 3, eligibleLaps: 7, actual: [], reference: [] };
function model(window: Partial<AdaptivePitWindow>): StrategyAdherenceModel {
  return {
    state: "within", currentPosition: 5, plannedStopLaps: [10], fuel: resource,
    tires: [resource, resource, resource, resource] as StrategyAdherenceModel["tires"],
    window: { state: "upcoming", earliestLap: 10, latestLap: 12, stopsRemaining: 1, limitedBy: "fuel", basis: "plan", reason: null, ...window },
  };
}
const fuel = (overrides?: Partial<{ raw: number; unit: "L" | "%"; available: boolean }>) => ({
  raw: overrides?.raw ?? 20,
  available: overrides?.available ?? true,
  display: { amount: overrides?.raw ?? 20, unit: overrides?.unit ?? "L" as const, fillRatio: 0.5 },
  capacity: 40,
  hasCapacity: true,
});
const derive = (overrides: Partial<Parameters<typeof deriveRacePlannerState>[0]> = {}) => deriveRacePlannerState({
  plan, model: model({}), currentLap: 5, fuel: fuel(), packetUnit: "litre", ...overrides,
});

describe("deriveRacePlannerState", () => {
  test("upcoming stop exposes refuel from the plan", () => {
    expect(derive().status).toMatchObject({
      phase: "upcoming", showPitWindow: true, stopsRemaining: 1,
      refuel: { visible: true, amount: 20, unit: "L" as StrategyFuelUnit },
    });
  });

  test("finish state hides refuel even when the plan has a next stint", () => {
    expect(derive({ model: model({ state: "finish", stopsRemaining: 0, basis: "plan" }) }).status).toMatchObject({
      phase: "finish", showPitWindow: false, stopsRemaining: 0,
      refuel: { visible: false, amount: null, unit: null },
    });
  });

  test("pit countdown follows the need to pit rather than an upcoming window alone", () => {
    expect(derive({ model: model({ state: "upcoming", stopsRemaining: 1 }) }).status.showPitWindow).toBe(true);
    expect(derive({ model: model({ state: "upcoming", stopsRemaining: 0 }) }).status.showPitWindow).toBe(false);
    expect(derive({ model: model({ state: "overdue", stopsRemaining: 1 }) }).status.showPitWindow).toBe(false);
  });

  test("active plan without a model keeps the pit window and refuel data", () => {
    expect(derive({ model: null }).status).toMatchObject({
      phase: "pit-window", state: null, showPitWindow: true,
      refuel: { visible: true, amount: 20, unit: "L" },
    });
  });

  test("fuel summary uses plan units with a plan and live display units without one", () => {
    expect(derive().fuel).toEqual({ startingFuel: 22, currentFuel: 20, unit: "L" });
    expect(derive({ plan: null }).fuel).toEqual({ startingFuel: null, currentFuel: 20, unit: "L" });
    expect(derive({ plan: null, fuel: fuel({ raw: 32, unit: "%" }) }).fuel).toEqual({ startingFuel: null, currentFuel: 32, unit: "percent" });
  });
});
