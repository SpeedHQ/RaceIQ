import { fireEvent, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import { RacePlanPicker } from "../../ui/RacePlanPicker";
import { carId, failure, fakeApi, gameId, pageRoutes, racePlan, renderRouted, restoreApi, trackId } from "../support/planner-ui";

afterEach(restoreApi);

test("choosing a saved plan makes it the active plan of this car and track and closes the list; a refusal keeps it open", async () => {
  const activate = "PUT /api/race-plans/active";
  const plans = [racePlan(), racePlan({ id: "plan-2", name: "Bravo" }), racePlan({ id: "plan-3", name: "Other car", carId: "642" }), racePlan({ id: "plan-4", name: "Other class", pi: 700 })];
  const api = fakeApi(pageRoutes(plans, { [activate]: () => failure() }));
  renderRouted(<RacePlanPicker gameId={gameId} carId={carId} trackId={trackId} pi={800} activePlanId="plan-1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Choose race plan" }));
  const rows = await screen.findAllByRole("listitem");
  expect(rows.map((row) => row.querySelector("p")!.textContent)).toEqual(["Alpha", "Bravo"]);
  expect(within(rows[0]!).getByRole<HTMLButtonElement>("button").disabled).toBe(true);
  const use = within(rows[1]!).getByRole("button", { name: "Use in race" });

  fireEvent.click(use);
  await screen.findByRole("alert");
  api.routes[activate] = { plan: plans[1] };
  fireEvent.click(use);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.bodies(activate).at(-1)).toEqual({ gameId, carId, trackId, planId: "plan-2" });
});
