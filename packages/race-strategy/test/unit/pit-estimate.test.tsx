import { act, fireEvent, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { gameStore } from "@raceiq/client-platform/stores/game";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import type { HistoricalBaseline, LiveStrategy } from "@raceiq/shared/racing/live/strategy";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { RaceStrategySnapshot } from "@raceiq/shared/racing/strategy/race-time-strategy";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { CompactRaceStrategy } from "../../ui/LiveRaceStrategy";
import { PitEstimate } from "../../ui/PitEstimate";
import { noteStrategyHistoryRevision, strategyKeys } from "../../ui/stint-strategy";
import { carId, fakeApi, failure, racePlan, renderRouted, restoreApi, stintSummary, trackId } from "../support/planner-ui";
import { estimate, execution, four, pitStop, rate, strategySnapshot } from "../support/strategy-ui";

beforeEach(() => gameStore.actions.setGameId("fm-2023"));
afterEach(() => { restoreApi(); telemetryStore.actions.clearTelemetry(); gameStore.actions.setGameId(null); });

const packet = {
  gameId: "fm-2023", LapNumber: 0, Fuel: 0.5, FuelCapacity: 0, TireWearFL: 0.1, TireWearFR: 0.1, TireWearRL: 0.1, TireWearRR: 0.1,
  carId, trackId, CarPerformanceIndex: 800,
} as unknown as TelemetryPacket;
const historical = { ...rate(0.03, "tankFraction/lap"), source: "history" as const };
const historicalWear = { ...rate(0.01, "wearFraction/lap"), source: "history" as const };
const baseline = (historyRevision: number): HistoricalBaseline => ({ ...estimate("e").baseline!, fuel: historical, tires: four(historicalWear), historyRevision });

function pit(driverKey: string, strategy: Partial<LiveStrategy> = {}): LivePitData {
  return {
    strategy: { sessionId: 7, driverKey, stintId: "s1", revision: 1, historyRevision: 1, fuel: historical, tires: four(historicalWear), baseline: baseline(1), persistence: "ok", ...strategy },
    fuelPerLap: 0.03, fuelLapsRemaining: 12, currentLapFuelUsed: 0, tireLapsToBad: null, tireLapsToCritical: null,
    tireEstimates: { toCliff: four(null), toDead: four(null), wearPerLap: four(0) }, tireWearPerLap: 0, pitInLaps: 12, limitedBy: "fuel", trackLength: 5_000,
    raceTimeLeftSeconds: null, raceLapsRemaining: null, raceLapsRemainingSource: null, fuelToFinish: null, fuelToAdd: null, pitRequired: null,
    estimateSource: "history", cliffPct: 40, deadPct: 20, tireLapsRemaining: null,
  };
}
const push = (snapshot: RaceStrategySnapshot) => act(() => telemetryStore.actions.setRaceStrategySnapshot(snapshot));
const text = (testId: string) => screen.getByTestId(testId).textContent;
const fuelPanel = () => text("fuel-remaining-panel");

test("historical rates stay hidden after a newer revision until its own baseline arrives", async () => {
  const baselines = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()];
  let asked = 0;
  fakeApi({ "GET /api/sessions/7/strategy-baseline": () => baselines[asked++]!.promise });
  const { queryClient } = renderRouted(<PitEstimate packet={packet} pit={pit("pending-driver")} />);
  await screen.findByTestId("pit-estimate-live");
  expect(fuelPanel()).toContain("3.00%/lap");
  act(() => { noteStrategyHistoryRevision({ type: "strategy-history-updated", gameId: "fm-2023", driverKey: "pending-driver", historyRevision: 5 }); });
  expect(fuelPanel()).not.toContain("3.00%/lap");
  expect(screen.queryByTestId("fuel-laps-remaining")).toBeNull();

  await act(async () => baselines[0]!.resolve({ baseline: baseline(1) }));
  await waitFor(() => expect(queryClient.isFetching({ queryKey: ["strategy-baseline"] })).toBe(0));
  expect(queryClient.getQueryState(strategyKeys.baseline("fm-2023", 7, "s1", "pending-driver"))?.status).toBe("error");
  expect(fuelPanel()).not.toContain("3.00%/lap");

  act(() => { void queryClient.resetQueries({ queryKey: ["strategy-baseline"] }); });
  await act(async () => baselines[1]!.resolve({ baseline: { ...baseline(5), fuel: { ...historical, value: 0.04 } } }));
  await waitFor(() => expect(fuelPanel()).toContain("4.00%/lap"));
});

test("an older revision never replaces a newer one", async () => {
  fakeApi({ "GET /api/sessions/7/strategy-baseline": () => failure() });
  for (const historyRevision of [5, 2]) noteStrategyHistoryRevision({ type: "strategy-history-updated", gameId: "fm-2023", driverKey: "ordered-driver", historyRevision });
  renderRouted(<PitEstimate packet={packet} pit={pit("ordered-driver", { historyRevision: 4 })} />);
  await screen.findByTestId("pit-estimate-live");
  expect(fuelPanel()).not.toContain("3.00%/lap");
});

test("measured rates of the current stint ignore history revisions", async () => {
  fakeApi({ "GET /api/sessions/7/strategy-baseline": () => failure() });
  noteStrategyHistoryRevision({ type: "strategy-history-updated", gameId: "fm-2023", driverKey: "measured-driver", historyRevision: 5 });
  renderRouted(<PitEstimate packet={packet} pit={pit("measured-driver", { fuel: rate(0.05, "tankFraction/lap") })} />);
  await screen.findByTestId("pit-estimate-live");
  expect(fuelPanel()).toContain("5.00%/lap");
});

test("a strategy that could not be saved warns on the card and in the timeline", async () => {
  fakeApi({ "GET /api/sessions/7/strategy-baseline": () => failure() });
  renderRouted(<PitEstimate packet={packet} pit={pit("saving-driver", { persistence: "error" })} />);
  expect((await screen.findByTestId("strategy-persistence-error")).getAttribute("role")).toBe("alert");
  fireEvent.click(screen.getByRole("button", { name: "Open strategy timeline" }));
  expect(within(await screen.findByRole("dialog")).getByTestId("strategy-persistence-error").textContent).toBe(screen.getAllByTestId("strategy-persistence-error")[0]!.textContent);
});

test("pushed snapshots update the card in revision order without any race-plan request", async () => {
  const api = fakeApi({ "GET /api/sessions/7/strategy-baseline": () => failure() });
  const plan = racePlan({ stints: [...racePlan().stints.slice(0, 1).map((stint) => ({ ...stint, endLap: 8 })), racePlan().stints[1]!] });
  renderRouted(<PitEstimate packet={packet} pit={pit("snapshot-driver")} />);
  await screen.findByTestId("pit-estimate-live");
  push(strategySnapshot(plan, { revision: 2, execution: execution({ remainingStopLaps: [8] }) }));
  await screen.findByTestId("race-strategy-live");
  expect([text("race-status-stint"), text("race-status-next-stop"), text("race-status-stops")]).toEqual(["Stint 1 of 2", "Next stop: lap 8", "Stops: 0"]);
  const planRequests = () => api.calls.filter((call) => /race-plans|race-strategy/.test(call.route)).length;
  const before = planRequests();

  push(strategySnapshot(plan, { revision: 3, execution: execution({ planId: "plan-2", replacement: { planId: "plan-2", lap: 5, reason: "early-stop" }, stops: [pitStop()], currentPlanStintIndex: 1, remainingStopLaps: [] }), limits: { minPitStops: 0, maxPitStops: null, stopsMade: 1 } }));
  expect([text("race-status-stint"), text("race-status-stops")]).toEqual(["Stint 2 of 2", "Stops: 1"]);
  expect(text("live-plan-replacement")).toContain("5");
  push(strategySnapshot(plan, { revision: 2 }));
  expect(text("race-status-stint")).toBe("Stint 2 of 2");
  expect(planRequests()).toBe(before);
});

test("a snapshot of another session or car does not become the live plan", async () => {
  fakeApi({ "GET /api/sessions/7/strategy-baseline": () => failure() });
  renderRouted(<PitEstimate packet={packet} pit={pit("other-driver")} />);
  await screen.findByTestId("pit-estimate-live");
  push(strategySnapshot(racePlan(), { sessionId: 8 }));
  expect(screen.queryByTestId("race-strategy-live")).toBeNull();
  push(strategySnapshot(racePlan({ carId: "642" })));
  expect(screen.queryByTestId("race-strategy-live")).toBeNull();
  push(strategySnapshot(racePlan(), { revision: 2 }));
  expect(screen.getByTestId("race-strategy-live")).toBeTruthy();
});

test("Forza's zero-based lap counter shows the first lap as plan lap 1", async () => {
  fakeApi({ "GET /api/sessions/7/strategy-baseline": () => failure(), "GET /api/race-plans/active": { plans: [] } });
  telemetryStore.actions.setRaceStrategySnapshot(strategySnapshot());
  renderRouted(<PitEstimate packet={packet} pit={pit("lap-driver")} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open strategy timeline" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByTestId("race-strategy-summary").textContent).toContain("Next planned pit: lap 5 · 5 laps remaining");
});

test("a stint without a tyre change forecasts carried tyres", async () => {
  const carried = (changeTires: boolean) => racePlan({ stints: racePlan().stints.map((stint, index) => ({ ...stint, evidence: stintSummary(), ...(index === 1 ? { changeTires } : {}) })) });
  renderRouted(<><section data-testid="carried"><CompactRaceStrategy plan={carried(false)} currentLap={7} /></section><section data-testid="fresh"><CompactRaceStrategy plan={carried(true)} currentLap={7} /></section></>);
  const caption = (testId: string) => screen.getByTestId(testId).querySelector("caption")!.textContent;
  await screen.findByTestId("carried");
  expect(caption("carried")).toMatch(/carried/i);
  expect(caption("fresh")).not.toMatch(/carried/i);
});
