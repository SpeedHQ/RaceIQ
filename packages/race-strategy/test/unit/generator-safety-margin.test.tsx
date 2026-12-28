import { fireEvent, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import type { RacePlanInput } from "@raceiq/shared/racing/strategy/race-plan";
import { RaceStrategiesPage } from "../../ui/RaceStrategiesPage";
import { evidenceFrom, fakeApi, gameId, pageRoutes, rankedPlan, renderRouted, restoreApi, stintSummary, type } from "../support/planner-ui";

afterEach(restoreApi);

test("the safety margin field shortens the generated stints", async () => {
  const optimize = "POST /api/race-plans/optimize";
  const api = fakeApi(pageRoutes([], {
    "GET /api/race-plans/generation-evidence": evidenceFrom(stintSummary()),
    [optimize]: { plans: [rankedPlan([5, 10])], forecastSource: "none" },
  }));
  renderRouted(<RaceStrategiesPage gameId={gameId} />);
  fireEvent.click(await screen.findByRole("button", { name: "Generate race plan" }));
  await screen.findByTestId("generation-evidence");
  const form = within(screen.getByTestId("race-strategy-generator"));
  type(form.getByLabelText("Plan name"), "Margin");
  type(form.getByLabelText("Total laps"), "12");
  type(form.getByLabelText(/^Fuel reserve/), "1");
  type(form.getByLabelText(/^Fuel tank capacity/), "50");
  type(form.getByLabelText(/^Safety margin/), "25");
  fireEvent.click(form.getByRole("button", { name: "Generate race plan" }));
  await waitFor(() => expect(api.count(optimize)).toBe(1));
  const { input } = api.bodies(optimize)[0] as { input: RacePlanInput };
  expect(input.generation?.safetyMarginFraction).toBe(0.25);
  expect(input.stints.map(({ endLap }) => endLap)).toEqual([3, 6, 9, 12]);
});
