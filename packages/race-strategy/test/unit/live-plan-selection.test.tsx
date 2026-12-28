import { fireEvent, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { gameStore } from "@raceiq/client-platform/stores/game";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { PitEstimate } from "../../ui/PitEstimate";
import { carId, failure, fakeApi, planStint, racePlan, renderRouted, restoreApi, trackId } from "../support/planner-ui";
import { four, renderChanging, strategySnapshot } from "../support/strategy-ui";

beforeEach(() => gameStore.actions.setGameId("fm-2023"));
afterEach(() => { restoreApi(); telemetryStore.actions.clearTelemetry(); gameStore.actions.setGameId(null); });

function packet(overrides: Partial<TelemetryPacket> = {}): TelemetryPacket {
  return {
    gameId: "fm-2023", LapNumber: 0, Fuel: 0.5, FuelCapacity: 0, TireWearFL: 0.1, TireWearFR: 0.1, TireWearRL: 0.1, TireWearRR: 0.1,
    carId, trackId, CarPerformanceIndex: 800, ...overrides,
  } as unknown as TelemetryPacket;
}
const unmeasured: LivePitData = {
  strategy: null, fuelPerLap: 0, fuelLapsRemaining: null, currentLapFuelUsed: 0, tireLapsToBad: null, tireLapsToCritical: null,
  tireEstimates: { toCliff: four(null), toDead: four(null), wearPerLap: four(0) }, tireWearPerLap: 0, pitInLaps: null, limitedBy: null, trackLength: 5_000,
  raceTimeLeftSeconds: null, raceLapsRemaining: null, raceLapsRemainingSource: null, fuelToFinish: null, fuelToAdd: null, pitRequired: null,
  estimateSource: null, cliffPct: 40, deadPct: 20, tireLapsRemaining: null,
};
const openTimeline = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Open strategy timeline" }));
  return screen.findByRole("dialog");
};

test("A6 without measured laps the card and timeline say the projection is unavailable, and Escape returns to the card", async () => {
  fakeApi({ "GET /api/race-plans/active": { plans: [] } });
  renderRouted(<PitEstimate packet={packet()} pit={unmeasured} />);
  const card = await screen.findByTestId("pit-estimate-live");
  expect(card.textContent).toContain("Projection unavailable");
  expect(within(card).getByTestId("fuel-remaining-panel").textContent).toContain("—");
  expect(card.textContent).not.toContain("No limiter");
  const dialog = await openTimeline();
  expect(dialog.textContent).toContain("Projection unavailable");
  expect(dialog.textContent).not.toContain("No limiter");
  expect(document.activeElement && dialog.contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open strategy timeline" })));
});

test("F1 shows its pit estimates while no race plan is selected", async () => {
  gameStore.actions.setGameId("f1-2025");
  fakeApi({ "GET /api/race-plans/active": { plans: [] } });
  telemetryStore.actions.setRaceStrategySnapshot(strategySnapshot(null));
  renderRouted(<PitEstimate packet={packet({ gameId: "f1-2025", Fuel: 40, FuelCapacity: 110 })} pit={null} />);
  const card = await screen.findByTestId("pit-estimate-live");
  expect(card.textContent).toContain("No plan loaded.");
  expect(card.textContent).toContain("90%FL");
  expect(screen.queryByTestId("race-strategy-live")).toBeNull();
  expect(screen.queryByTestId("strategy-adherence-widget")).toBeNull();
});

test("S2 the live plan disappears for another car, track or PI and comes back with its own", async () => {
  fakeApi({ "GET /api/race-plans/active": { plans: [racePlan()] }, "GET /api/sessions/7/stints": { stints: [] } });
  telemetryStore.actions.setRaceStrategySnapshot(strategySnapshot());
  const show = await renderChanging(<PitEstimate packet={packet()} pit={null} />);
  expect(screen.getByTestId("race-strategy-live")).toBeDefined();
  for (const other of [{ CarPerformanceIndex: 801 }, { CarPerformanceIndex: 0 }, { carId: "0" }, { trackId: "0" }]) {
    show(<PitEstimate packet={packet(other as Partial<TelemetryPacket>)} pit={null} />);
    expect(screen.queryByTestId("race-strategy-live"), JSON.stringify(other)).toBeNull();
    expect(screen.getByTestId("pit-estimate-live")).toBeDefined();
    show(<PitEstimate packet={packet()} pit={null} />);
    expect(screen.getByTestId("race-strategy-live"), JSON.stringify(other)).toBeDefined();
  }
});

test("S2 a failed active-plan request keeps the live plan, and Retry restores its timeline details", async () => {
  const plan = racePlan({ stints: [5, 10].map((endLap) => ({ ...planStint(endLap, { compounds: four(null) }), evidence: null })) });
  const api = fakeApi({ "GET /api/race-plans/active": () => failure(), "GET /api/sessions/7/stints": { stints: [] } });
  telemetryStore.actions.setRaceStrategySnapshot(strategySnapshot(plan));
  renderRouted(<PitEstimate packet={packet()} pit={null} />);
  expect(await screen.findByTestId("race-strategy-live")).toBeDefined();
  const dialog = await openTimeline();
  const details = await within(dialog).findByTestId("live-race-strategy");
  const alert = await within(details).findByRole("alert");
  expect(alert.textContent).toContain("Could not load the active race plan.");
  const tire = within(within(dialog).getByTestId("race-strategy-summary")).getAllByTestId("race-strategy-tire-life")[0]!;
  expect(tire.textContent).toContain("Unknown");
  expect(tire.textContent).toContain("Unavailable");
  api.routes["GET /api/race-plans/active"] = { plans: [plan] };
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(details.textContent).toContain(plan.name));
  expect(within(details).queryByRole("alert")).toBeNull();
  expect(screen.getByTestId("race-strategy-live")).toBeDefined();
});
