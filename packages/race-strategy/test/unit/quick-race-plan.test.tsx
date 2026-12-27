import { fireEvent, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import type { RacePlanInput } from "@raceiq/shared/racing/strategy/race-plan";
import { QuickRacePlanDialog } from "../../ui/QuickRacePlanDialog";
import { carId, completeReadiness, emptyReadiness, evidenceFrom, failure, fakeApi, gameId, pageRoutes, racePlan, rankedPlan, renderRouted, restoreApi, stintSummary, trackId } from "../support/planner-ui";

afterEach(restoreApi);

const evidenceRoute = "GET /api/race-plans/generation-evidence";
const optimizeRoute = "POST /api/race-plans/optimize";
const measured = { ...evidenceFrom(stintSummary({ compounds: [null, null, null, null] })), readiness: { ...completeReadiness, liveStintIncluded: true } };

async function openQuickPlan(overrides: Record<string, unknown> = {}) {
  const api = fakeApi(pageRoutes([], {
    [evidenceRoute]: measured,
    [optimizeRoute]: (body: unknown) => {
      const { input } = body as { input: RacePlanInput };
      return { plans: [{ ...rankedPlan(input.stints.map(({ endLap }) => endLap)), stints: input.stints }], forecastSource: "none" };
    },
    ...overrides,
  }));
  renderRouted(<QuickRacePlanDialog gameId={gameId} sessionId={7} carId={carId} trackId={trackId} />);
  fireEvent.click(await screen.findByTestId("generate-race-plan-trigger"));
  const dialog = within(await screen.findByTestId("generate-race-plan-dialog"));
  return { api, dialog, generate: () => dialog.getByTestId<HTMLButtonElement>("quick-race-plan-generate") };
}

test("the quick plan says what is missing and Check again picks up the current stint", async () => {
  const { api, dialog, generate } = await openQuickPlan({ [evidenceRoute]: { baseline: null, readiness: { ...emptyReadiness, completedLaps: 1, missing: ["fuel"] } } });
  const readiness = await dialog.findByTestId("generation-readiness");
  expect(readiness.dataset.ready).toBe("false");
  expect(readiness.textContent).toContain("Not enough data to plan this race yet.");
  expect(within(readiness).getByTestId("readiness-fuel").dataset.ok).toBe("false");
  expect(within(readiness).getByTestId("readiness-laps").dataset.ok).toBe("true");
  expect(generate().disabled).toBe(true);
  expect(dialog.queryByTestId("quick-race-plan-rates")).toBeNull();

  api.routes[evidenceRoute] = measured;
  fireEvent.click(dialog.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(dialog.getByTestId("generation-readiness").dataset.ready).toBe("true"));
  expect(dialog.getByTestId("generation-readiness").textContent).toContain("includes your current stint");
  expect(dialog.getByTestId("quick-race-plan-rates").textContent).toMatch(/Fuel per lap.*Tire wear per lap/);
  expect(dialog.getByLabelText<HTMLInputElement>(/^Fuel tank capacity/).value).toBe("100");
  expect(generate().disabled).toBe(false);
  expect(dialog.queryByRole("button", { name: "Check again" })).toBeNull();
});

test("the quick plan asks for the tires, then saves the chosen plan and selects it for the race", async () => {
  const { api, dialog, generate } = await openQuickPlan({
    "POST /api/race-plans": () => failure(),
    "PUT /api/race-plans/active": { plan: null },
  });
  await dialog.findByTestId("quick-race-plan-compound");
  fireEvent.click(generate());
  expect(dialog.getByRole("alert").textContent).toBe("Choose the tires used for these laps.");
  expect(api.count(optimizeRoute)).toBe(0);
  fireEvent.change(dialog.getByTestId("quick-race-plan-compound"), { target: { value: "sport" } });
  expect(dialog.queryByRole("alert")).toBeNull();
  fireEvent.click(generate());
  await dialog.findByTestId("quick-race-plan-options");

  fireEvent.click(dialog.getByTestId("quick-race-plan-save"));
  expect((await dialog.findByRole("alert")).textContent).toContain("Could not save plan");
  expect(api.count("PUT /api/race-plans/active")).toBe(0);
  api.routes["POST /api/race-plans"] = (body: unknown) => racePlan({ ...(body as RacePlanInput), id: "quick-1", stints: (body as RacePlanInput).stints.map((stint) => ({ ...stint, evidence: null })) });
  fireEvent.click(dialog.getByTestId("quick-race-plan-save"));
  await waitFor(() => expect(screen.queryByTestId("generate-race-plan-dialog")).toBeNull());
  const saved = api.bodies("POST /api/race-plans")[1] as RacePlanInput;
  expect(saved.stints.length).toBeGreaterThan(1);
  expect(saved.stints.every(({ compounds }) => compounds.every((compound) => compound === "sport"))).toBe(true);
  expect(api.bodies("PUT /api/race-plans/active")).toEqual([{ gameId, carId, trackId, planId: "quick-1" }]);
});
