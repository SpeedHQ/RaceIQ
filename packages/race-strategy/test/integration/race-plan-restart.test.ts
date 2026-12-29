import { expect, test } from "bun:test";
import { ActiveRacePlansResponseSchema, RacePlanSchema } from "@raceiq/shared/racing/strategy/race-plan";
import { apiRequest, withStrategyServer } from "../support/server";

test("plans selected for different combinations stay selected after the app restarts", () => withStrategyServer(async (runtime) => {
  const combos = [
    { gameId: "fm-2023", carId: "639", trackId: "5" },
    { gameId: "fm-2023", carId: "639", trackId: "6" },
    { gameId: "f1-2025", carId: "639", trackId: "5" },
  ];
  const selected: string[] = [];
  for (const combo of combos) {
    const created = await apiRequest(runtime.apiURL, "/api/race-plans", { method: "POST", json: {
      ...combo, name: `${combo.gameId} at ${combo.trackId}`, pi: combo.gameId === "fm-2023" ? 800 : null, totalLaps: 20, fuelUnit: "tankFraction", notes: "",
      stints: [10, 20].map((endLap) => ({ endLap, startFuel: 0.5, compounds: [null, null, null, null], sourceSessionId: null, sourceStintId: null })),
    } });
    expect(created.status, created.text).toBe(201);
    const { id } = RacePlanSchema.parse(JSON.parse(created.text));
    const pinned = await apiRequest(runtime.apiURL, "/api/race-plans/active", { method: "PUT", json: { ...combo, planId: id } });
    expect(pinned.ok, pinned.text).toBe(true);
    selected.push(id);
  }

  await runtime.restart();

  const active = await apiRequest(runtime.apiURL, "/api/race-plans/active");
  expect(ActiveRacePlansResponseSchema.parse(JSON.parse(active.text)).plans.map(({ id }) => id).sort()).toEqual([...selected].sort());
}), 60_000);
