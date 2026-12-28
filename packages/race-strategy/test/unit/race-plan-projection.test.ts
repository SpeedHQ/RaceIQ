import { describe, expect, test } from "bun:test";
import type { RacePlan, RacePlanStintInput } from "@raceiq/shared/racing/strategy/race-plan";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import { isRacePlanApplicable, projectRacePlan, racePlanProgress } from "../../ui/race-plan-projection";

const rate = (value: number, unit: "L/lap" | "wearFraction/lap") => ({ value, unit, eligibleLaps: 10, source: "history" as const, provisional: false, unavailableReason: null });
const evidence: StintSummary = {
  id: "stint", sessionId: 7, driverKey: "driver", ordinal: 1, status: "completed", gameId: "acc", trackId: "track", carId: "car", pi: null,
  compounds: ["medium", "medium", "medium", "medium"],
  compatibility: { fuelSemanticVersion: "fuel-v1", tireSemanticVersions: ["t", "t", "t", "t"], setupKey: null, conditions: { weather: null, airTemperatureC: null, trackTemperatureC: null } },
  startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:20:00Z", firstLapNumber: 1, lastLapNumber: 10, boundary: { reason: "pit", confidence: "observed" }, completedLaps: 10,
  fuel: rate(2, "L/lap"), tires: [0, 1, 2, 3].map(() => rate(0.02, "wearFraction/lap")) as StintSummary["tires"],
  measuredFuelUsed: 20, fuelUnit: "L", fuelCoverage: "complete", averageLapSeconds: 90, paceLaps: 10, exclusions: [], algorithmVersion: "v1", revision: 1,
};
const medium: RacePlanStintInput["compounds"] = ["medium", "medium", "medium", "medium"];
const stint = (endLap: number, extra: Partial<RacePlanStintInput> = {}): RacePlanStintInput => ({ endLap, startFuel: 30, compounds: medium, sourceSessionId: null, sourceStintId: null, ...extra });
const identity = { gameId: "acc" as const, carId: "car", trackId: "track", pi: null, fuelUnit: "L" as const };
const thresholds = () => ({ cliffPct: 20, deadPct: 10 });
const project = (stints: RacePlanStintInput[], generation?: { fuelReserve: number }) => projectRacePlan({ ...identity, stints, generation }, () => evidence, thresholds);

describe("projectRacePlan", () => {
  test("carried tires start from the previous stint's projected wear", () => {
    const [first, second] = project([stint(10), stint(20, { changeTires: false })]);
    expect(first!.tires[0]!.health).toBeCloseTo(80, 8);
    expect(first!.tiresFresh).toBe(true);
    expect(second!.tiresFresh).toBe(false);
    expect(second!.tires[0]!.health).toBeCloseTo(60, 8);
    expect(second!.tires[0]!.cliffLaps).toBeCloseTo(30, 8);
  });
  test("absent changeTires means fresh tires", () => {
    const second = project([stint(10), stint(20)])[1]!;
    expect(second.tiresFresh).toBe(true);
    expect(second.tires[0]!.health).toBeCloseTo(80, 8);
  });
  test("a changed compound on a kept set leaves that wheel unknown", () => {
    const soft: RacePlanStintInput["compounds"] = ["soft", "medium", "medium", "medium"];
    const second = project([stint(10), stint(20, { changeTires: false, compounds: soft })])[1]!;
    expect(second.tires[0]!.health).toBeNull();
    expect(second.tires[1]!.health).toBeCloseTo(60, 8);
  });
  test("fuel warning triggers below the configured reserve", () => {
    expect(project([stint(10, { startFuel: 21 })], { fuelReserve: 2 })[0]!.fuelWarning).toBe(true);
    expect(project([stint(10, { startFuel: 21 })])[0]!.fuelWarning).toBe(false);
  });
});

describe("racePlanProgress", () => {
  const plan: RacePlan = {
    id: "plan", name: "p", gameId: "acc", carId: "car", trackId: "track", pi: null, totalLaps: 20, raceLength: { mode: "laps" }, fuelUnit: "L", notes: "",
    stints: [stint(10), stint(20)].map((item) => ({ ...item, evidence: null })), createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
  };
  test("lap 1 is the first stint; the stint's last lap stays in it; the next lap rolls over", () => {
    expect(racePlanProgress(plan, 1).index).toBe(0);
    expect(racePlanProgress(plan, 10).index).toBe(0);
    expect(racePlanProgress(plan, 11).index).toBe(1);
  });
  test("lap 0 is not a valid lap; the lap after the finish is complete", () => {
    expect(racePlanProgress(plan, 0)).toMatchObject({ index: -1, currentStint: null, finished: false });
    expect(racePlanProgress(plan, 21)).toMatchObject({ index: -1, currentStint: null, finished: true });
  });
});

describe("isRacePlanApplicable", () => {
  const plan = { gameId: "fm-2023", carId: "639", trackId: "5", pi: 800 } as RacePlan;
  const live = { gameId: "fm-2023" as const, carId: "639", trackId: "5", pi: 800 };
  test("S2 applies only to the plan's own car and track", () => {
    expect(isRacePlanApplicable(plan, live)).toBe(true);
    expect(isRacePlanApplicable(plan, { ...live, carId: "642" })).toBe(false);
    expect(isRacePlanApplicable(plan, { ...live, trackId: "6" })).toBe(false);
    expect(isRacePlanApplicable(plan, { ...live, carId: "0" })).toBe(false);
    expect(isRacePlanApplicable(plan, { ...live, trackId: "0" })).toBe(false);
  });
  test("S2 the same car and track ids in another game are another plan", () => {
    expect(isRacePlanApplicable(plan, { ...live, gameId: "f1-2025" })).toBe(false);
  });
  test("Forza also needs the plan's performance index, other games ignore it", () => {
    expect(isRacePlanApplicable(plan, { ...live, pi: 700 })).toBe(false);
    expect(isRacePlanApplicable(plan, { ...live, pi: null })).toBe(false);
    expect(isRacePlanApplicable({ ...plan, gameId: "acc" }, { ...live, gameId: "acc", pi: null })).toBe(true);
  });
});
