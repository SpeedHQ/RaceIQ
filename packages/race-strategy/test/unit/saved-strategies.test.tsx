import { fireEvent, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import { RaceStrategiesPage } from "../../ui/RaceStrategiesPage";
import { racePlanKeys } from "../../ui/race-plans";
import { button, click, fakeApi, gameId, pageRoutes, racePlan, renderRouted, restoreApi, type } from "../support/planner-ui";

afterEach(restoreApi);

const alpha = racePlan();
const beta = racePlan({ id: "plan-2", name: "Beta", carId: "642", trackId: "6" });

async function openPage(plans = [alpha, beta], overrides = {}) {
  const api = fakeApi(pageRoutes(plans, overrides));
  const view = renderRouted(<RaceStrategiesPage gameId={gameId} />);
  await screen.findByTestId("saved-strategies-table");
  return { api, ...view };
}

test("AF3 saved rows name the car and track instead of their ids", async () => {
  await openPage();
  const table = screen.getByTestId("saved-strategies-table");
  expect(table.textContent).toContain(`Updated ${new Date(alpha.updatedAt).toLocaleString()}`);
  await waitFor(() => expect(table.textContent).toContain("Car: Test Car · Track: Test Ring · Full"));
  expect(table.textContent).toContain("Car: Other Car · Track: Other Ring · Short");
});

test("AF2 the filter matches plan, car and track names and says when nothing matches", async () => {
  await openPage();
  await waitFor(() => expect(screen.getByTestId("saved-strategies-table").textContent).toContain("Other Car"));
  const filter = screen.getByRole("searchbox");
  const names = () => screen.queryAllByRole("listitem").map((row) => within(row).getByRole("group").getAttribute("aria-label"));
  for (const text of ["bet", "other car", "OTHER RING"]) {
    type(filter, text);
    expect(names(), text).toEqual(["Beta"]);
  }
  type(filter, "no such plan");
  expect(names()).toEqual([]);
  expect(screen.getByRole("status").textContent).toBe("No plans match the filter.");
  type(filter, "");
  expect(names()).toEqual(["Alpha", "Beta"]);
});

test("AF1 deleting a plan asks first and cancelling keeps it", async () => {
  let plans = [alpha];
  const { api } = await openPage(plans, {
    "GET /api/race-plans/summaries": () => ({ plans: plans.map((plan) => ({ id: plan.id, name: plan.name, gameId, carId: plan.carId, trackId: plan.trackId, pi: 800, totalLaps: 10, stintCount: 2, weather: "any", createdAt: plan.createdAt, updatedAt: plan.updatedAt })) }),
    "DELETE /api/race-plans/plan-1": () => { plans = []; return { deleted: true }; },
  });
  const askDelete = async () => {
    fireEvent.click(button("More actions for Alpha"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    return screen.findByRole("dialog");
  };
  const first = await askDelete();
  expect(first.textContent).toContain("Alpha");
  fireEvent.click(within(first).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.count("DELETE /api/race-plans/plan-1")).toBe(0);
  fireEvent.click(within(await askDelete()).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByTestId("saved-strategies-table")).toBeNull());
  expect(api.count("DELETE /api/race-plans/plan-1")).toBe(1);
});

test("AF2 duplicating opens an unsaved copy that saves as a new plan", async () => {
  const { api } = await openPage([alpha, beta], { "POST /api/race-plans": racePlan({ id: "plan-3", name: "Alpha (copy)" }) });
  fireEvent.click(button("More actions for Alpha"));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
  expect((await screen.findByRole<HTMLInputElement>("textbox", { name: "Plan name" })).value).toBe("Alpha (copy)");
  const writes = () => api.calls.filter(({ route }) => !route.startsWith("GET")).map(({ route }) => route);
  expect(writes()).toEqual([]);
  click("Save plan");
  await waitFor(() => expect(writes()).toEqual(["POST /api/race-plans"]));
  expect(api.bodies("POST /api/race-plans")[0]).toMatchObject({ name: "Alpha (copy)" });
  await waitFor(() => expect(screen.getAllByRole("status").map((status) => status.textContent)).toContain("Plan saved."));
  expect(writes()).toEqual(["POST /api/race-plans"]);
});

test("AF11 the page reads the list once and one preview plan, never polls, and refreshes when plans change", async () => {
  const { api, queryClient } = await openPage();
  const summaries = "GET /api/race-plans/summaries";
  await waitFor(() => expect(api.count("GET /api/race-plans/plan-1")).toBe(1));
  expect(api.count(summaries)).toBe(1);
  expect(api.count("GET /api/race-plans/plan-2")).toBe(0);
  for (const query of queryClient.getQueryCache().findAll({ queryKey: racePlanKeys.prefix })) {
    for (const observer of query.observers) expect(observer.options.refetchInterval ?? false).toBe(false);
  }
  await queryClient.invalidateQueries({ queryKey: racePlanKeys.prefix });
  expect(api.count(summaries)).toBe(2);
  const previews = api.count("GET /api/race-plans/plan-1");
  click("Alpha");
  await screen.findByRole("textbox", { name: "Plan name" });
  expect(api.count("GET /api/race-plans/plan-1")).toBe(previews + 1);
});

test("AF1 going back or navigating with unsaved changes asks; discarding leaves without saving", async () => {
  const { api, router } = await openPage();
  click("Alpha");
  const name = await screen.findByRole<HTMLInputElement>("textbox", { name: "Plan name" });
  type(name, "Alpha edited");
  click("Back to race plans");
  let dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("Discard unsaved changes?");
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(name.value).toBe("Alpha edited");

  void router.navigate({ to: "/elsewhere" as never });
  dialog = await screen.findByRole("dialog");
  expect(router.state.location.pathname).toBe("/");
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  click("Back to race plans");
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Discard changes" }));
  await screen.findByTestId("saved-strategies-table");
  expect(api.calls.filter(({ route }) => !route.startsWith("GET"))).toEqual([]);
});

test("AF1 discarding while navigating opens the page the driver asked for", async () => {
  const { api, router } = await openPage();
  click("Alpha");
  type(await screen.findByRole("textbox", { name: "Plan name" }), "Alpha edited");
  void router.navigate({ to: "/elsewhere" as never });
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Discard changes" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/elsewhere"));
  await waitFor(() => expect(screen.queryByTestId("race-strategy-planner")).toBeNull());
  expect(api.calls.filter(({ route }) => !route.startsWith("GET"))).toEqual([]);
});

test("AF1 going back without changes does not ask", async () => {
  await openPage();
  click("Alpha");
  await screen.findByRole("textbox", { name: "Plan name" });
  click("Back to race plans");
  await screen.findByTestId("saved-strategies-table");
  expect(screen.queryByRole("dialog")).toBeNull();
});
