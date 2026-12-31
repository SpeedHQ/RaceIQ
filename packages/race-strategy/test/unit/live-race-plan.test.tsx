import { act, fireEvent, render, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import { publishPipelineEvent } from "@raceiq/client-platform/stores/pipeline-events";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import type { AutoRacePlanStatus } from "@raceiq/shared/racing/strategy/auto-race-plan";
import type { DamageState } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { AutoPlanStatusText } from "../../ui/AutoPlanStatusText";
import { LiveDamageSection } from "../../ui/LiveDamageSection";
import { LiveRacePlanPanel } from "../../ui/LiveRacePlanPanel";
import { RacePlanExecutionReview } from "../../ui/RacePlanExecutionReview";
import { fakeApi, failure, racePlan, rankedPlan, renderRouted, restoreApi } from "../support/planner-ui";
import { execution, four, pitStop, renderChanging, strategySnapshot } from "../support/strategy-ui";

afterEach(() => { restoreApi(); telemetryStore.actions.clearTelemetry(); });

const autoPlan = (overrides: Partial<AutoRacePlanStatus>): AutoRacePlanStatus => ({ state: "provisional", reason: null, missing: [], measuredLaps: { fuel: 1, tires: 1 }, lockAtMeasuredLaps: 3, planId: "plan-1", generatedLap: 1, ...overrides });
const damage = (overrides: Partial<DamageState> = {}): DamageState => ({
  damaged: true, sinceLap: 4, channels: { front: 0.4 }, status: "measured", costSecondsPerLap: 8, costStandardError: 0.1, lapsMeasured: 2,
  costToFlagSeconds: 32, repairSeconds: 10, repairSource: "settings", advice: "repair-at-next-stop", ...overrides,
});
const text = (testId: string) => screen.getByTestId(testId).textContent;

test("damage shows lap progress until its cost is measured", () => {
  const { rerender } = render(null);
  rerender(<LiveDamageSection damage={damage({ status: "measuring", costSecondsPerLap: null, lapsMeasured: 1, advice: null })} />);
  expect(text("live-plan-damage-measuring")).toMatch(/1.*2/);
  expect(screen.queryByTestId("live-plan-damage-cost")).toBeNull();
  rerender(<LiveDamageSection damage={damage()} />);
  expect(screen.queryByTestId("live-plan-damage-measuring")).toBeNull();
  expect([text("live-plan-damage-cost"), text("live-plan-damage-flag")]).toEqual(["8.0 s", "32.0 s"]);
  expect(text("live-plan-damage-repair")).toContain("10.0 s");
  expect(screen.getByTestId("live-plan-damage-source").dataset.source).toBe("settings");
  expect(text("live-plan-damage-advice")).toMatch(/next/i);
});

test("a game without damage data, or an undamaged car, shows no damage section", () => {
  const { rerender, container } = render(null);
  rerender(<LiveDamageSection damage={null} />);
  expect(container.innerHTML).toBe("");
  rerender(<LiveDamageSection damage={damage({ damaged: false, status: "none" })} />);
  expect(container.innerHTML).toBe("");
});

test("an automatic plan without a plan yet explains why", async () => {
  const show = await renderChanging(null);
  const shown = (overrides: Partial<AutoRacePlanStatus>) => { show(<AutoPlanStatusText autoPlan={autoPlan(overrides)} />); return document.querySelector("[data-testid^=live-plan-auto]")?.textContent ?? null; };
  const texts = [
    shown({ state: "disabled" }), shown({ state: "unavailable", reason: "game" }), shown({ state: "unavailable", reason: "not-race" }),
    shown({ state: "waiting", reason: "race-length" }), shown({ state: "waiting", reason: "capacity" }), shown({ state: "waiting", reason: "evidence" }),
    shown({ state: "failed", reason: "invalid-pit-stop-limits" }), shown({ state: "failed", reason: "limit-cannot-be-met" }), shown({ state: "failed", reason: "no-feasible-plan" }),
  ];
  expect(texts.every(Boolean)).toBe(true);
  expect(new Set(texts).size).toBe(texts.length);
  expect(shown({ state: "locked" })).toBeNull();
  shown({ state: "disabled" });
  expect(screen.getByRole("link", { name: "Open settings" }).getAttribute("href")).toBe("/settings/games");
});

test("a provisional automatic plan can be kept and then confirms it", async () => {
  const auto = racePlan({ origin: "auto" });
  const api = fakeApi({ "POST /api/race-plans/plan-1/keep": racePlan() });
  let kept = false;
  const ui = () => <LiveRacePlanPanel snapshot={strategySnapshot(auto, { autoPlan: autoPlan({ state: kept ? "kept" : "provisional" }) })} plan={kept ? racePlan() : auto} />;
  const show = await renderChanging(ui());
  expect(text("live-plan-auto-provisional")).toContain("3");
  fireEvent.click(screen.getByTestId("live-plan-auto-keep"));
  await waitFor(() => expect(api.bodies("POST /api/race-plans/plan-1/keep")).toEqual([{ activate: true }]));
  kept = true;
  show(ui());
  await screen.findByTestId("live-plan-auto-kept");
  expect(screen.queryByTestId("live-plan-auto-keep")).toBeNull();
});

test("adopting a recalculated plan sends the shown revision, and a conflict loads the newest snapshot", async () => {
  const plan = racePlan();
  const shown = strategySnapshot(plan, { execution: execution({ replacement: { planId: "plan-1", lap: 5, reason: "early-stop" }, active: "re-anchored", recalculated: rankedPlan([5, 10]) }) });
  const newer = strategySnapshot(plan, { revision: 9 });
  const api = fakeApi({ "POST /api/race-plans/plan-1/adopt-recalculated": () => failure(409), "GET /api/race-strategy/snapshot": newer });
  const show = await renderChanging(<LiveRacePlanPanel snapshot={shown} plan={plan} />);
  fireEvent.click(screen.getByTestId("live-plan-adopt"));
  await screen.findByTestId("live-plan-adopt-error");
  expect(api.bodies("POST /api/race-plans/plan-1/adopt-recalculated")).toEqual([{ sessionId: 7, executionRevision: 3, planUpdatedAt: "2026-01-02T00:00:00.000Z" }]);
  await waitFor(() => expect(telemetryStore.get().raceStrategySnapshot?.revision).toBe(9));
  show(<LiveRacePlanPanel snapshot={strategySnapshot(plan, { execution: execution({ active: "recalculated", recalculated: rankedPlan([5, 10]) }) })} plan={plan} />);
  expect(screen.queryByTestId("live-plan-adopt")).toBeNull();
});

const event = (id: number, type: string, sessionId = 7) => ({
  id: String(id), type, source: "race-strategy", sessionId, lap: id, createdAt: "2026-01-02T00:00:00.000Z", durable: true,
  payload: { severity: "info", payload: { lap: id, kind: "pit-stop", reason: "early-stop", planName: "Alpha", seconds: 5 } },
});

test("the session review lists pit entries and its own events newest first, live ones included", async () => {
  fakeApi({ "GET /api/events": [event(2, "off-plan"), event(1, "pit-stop"), event(3, "replacement-plan-created"), event(9, "pit-stop", 8)] });
  const entries = [
    { lap: 5, kind: "pit-stop" as const, stationarySeconds: 12, lossSeconds: 30, stopOrdinal: 1 },
    { lap: 8, kind: "drive-through" as const, stationarySeconds: 0, lossSeconds: null, stopOrdinal: null, penaltySeconds: 5 },
  ];
  const plan = racePlan({ origin: "auto" });
  renderRouted(<RacePlanExecutionReview snapshot={strategySnapshot(plan, { pitStops: [pitStop({ service: { fuelAdded: 0.3, tyresChanged: four(true), energyAdded: null } })], pitLaneEntries: entries })} plan={plan} />);
  await waitFor(() => expect(screen.getAllByTestId("session-strategy-event")).toHaveLength(3));
  act(() => { publishPipelineEvent(event(4, "drive-through")); publishPipelineEvent(event(4, "drive-through")); publishPipelineEvent(event(10, "pit-stop", 8)); });
  expect(screen.getAllByTestId("session-strategy-event").map((item) => item.dataset.eventKey)).toEqual(["drive-through", "replacement-plan-created", "off-plan", "pit-stop"]);
  expect(screen.getAllByTestId("session-pit-entry").map((item) => item.dataset.kind)).toEqual(["pit-stop", "drive-through"]);
  expect(screen.getAllByTestId("session-pit-entry-penalty").map((item) => item.textContent)).toEqual([expect.stringContaining("5.0")]);
  expect(text("session-plan-stop-delta-1")).toBe("-3");
  expect(screen.getByText("Auto")).toBeTruthy();
});
