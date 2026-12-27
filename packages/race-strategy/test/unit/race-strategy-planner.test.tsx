import { act, fireEvent, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import type { RacePlan, RacePlanInput } from "@raceiq/shared/racing/strategy/race-plan";
import { RaceStrategiesPage } from "../../ui/RaceStrategiesPage";
import { button, carId, click, fakeApi, gameId, pageRoutes, planStint, racePlan, rankedPlan, renderRouted, restoreApi, trackId, type } from "../support/planner-ui";

afterEach(restoreApi);

type Planner = Awaited<ReturnType<typeof openPlan>>["planner"];

const savedStints = (...stints: ReturnType<typeof planStint>[]): RacePlan["stints"] => stints.map((stint) => ({ ...stint, evidence: null }));

async function openPlan(plan = racePlan(), overrides: Record<string, unknown> = {}) {
  const api = fakeApi(pageRoutes([plan], overrides));
  renderRouted(<RaceStrategiesPage gameId={plan.gameId} />);
  fireEvent.click(await screen.findByRole("button", { name: plan.name }));
  const planner = await screen.findByTestId("race-strategy-planner");
  await within(planner).findByRole("combobox", { name: "Car" });
  await waitFor(() => expect(within(planner).getByRole<HTMLInputElement>("combobox", { name: "Car" }).value).toBe("Test Car"));
  return { api, planner: within(planner), element: planner };
}

const generateButton = (planner: Planner) => planner.getByRole<HTMLButtonElement>("button", { name: "Generate race plan" });
const endLaps = (planner: Planner) => planner.getAllByLabelText<HTMLInputElement>("Pit / finish lap").map((input) => input.value);

test("R7 a pending save locks every planner control and Back, and a finished save unlocks them", async () => {
  const held = Promise.withResolvers<RacePlan>();
  const plan = racePlan();
  const { planner, element } = await openPlan(plan, {
    "PUT /api/race-plans/plan-1": () => held.promise,
  });
  const editable = () => [...element.querySelectorAll<HTMLInputElement>("input, select, textarea")];
  const labels = ["Plan name", "Total laps", "Race length", "PI", "Notes", "Minimum pit stops", "Maximum pit stops", /^Fuel tank capacity/, /^Fuel reserve/];
  for (const label of labels) expect(planner.getByLabelText<HTMLInputElement>(label).disabled, String(label)).toBe(false);
  expect(planner.getAllByRole("button", { name: "Remove stint / pit stop" })).toHaveLength(2);

  click("Save changes");
  await waitFor(() => expect(button("Back to race plans").disabled).toBe(true));
  expect(editable().filter((input) => !input.disabled).map((input) => input.outerHTML)).toEqual([]);
  for (const name of ["Add pit stop", "Generate race plan", "Stop using in race"]) expect(planner.getByRole<HTMLButtonElement>("button", { name }).disabled, name).toBe(true);
  for (const name of ["Remove stint / pit stop", "Apply FL to all"]) {
    for (const control of planner.getAllByRole<HTMLButtonElement>("button", { name })) expect(control.disabled, name).toBe(true);
  }

  await act(async () => held.resolve(plan));
  await waitFor(() => expect(planner.getAllByRole("status").map((status) => status.textContent)).toContain("Plan saved."));
  expect(button("Back to race plans").disabled).toBe(false);
  for (const label of labels) expect(planner.getByLabelText<HTMLInputElement>(label).disabled, String(label)).toBe(false);
  expect(planner.getByRole<HTMLButtonElement>("button", { name: "Add pit stop" }).disabled).toBe(false);
});

test("R7 Add pit stop splits the first stint long enough to split and stops when none is", async () => {
  const { planner } = await openPlan(racePlan({ totalLaps: 4, stints: savedStints(planStint(3), planStint(4)) }));
  expect(endLaps(planner)).toEqual(["3", "4"]);
  const add = planner.getByRole<HTMLButtonElement>("button", { name: "Add pit stop" });
  fireEvent.click(add);
  expect(endLaps(planner)).toEqual(["1", "3", "4"]);
  fireEvent.click(add);
  expect(endLaps(planner)).toEqual(["1", "2", "3", "4"]);
  expect(add.disabled).toBe(true);
});

test("E2 a plan without a tank capacity cannot generate, and unlearned pace is said on each option", async () => {
  const fallback = { raceSeconds: null, confidence: "low", basis: "fewest-stops" } as const;
  const { planner } = await openPlan(racePlan({ generation: null, gameId: "f1-2025" }), {
    "POST /api/race-plans/optimize": { plans: [rankedPlan([5, 10], { projection: fallback })], forecastSource: "none" },
  });
  for (const conditions of planner.getAllByLabelText<HTMLSelectElement>("Expected conditions")) expect(conditions.value).toBe("");
  const capacity = planner.getByLabelText<HTMLInputElement>(/^Fuel tank capacity/);
  expect(capacity.getAttribute("aria-invalid")).toBe("true");
  expect(generateButton(planner).disabled).toBe(true);
  type(capacity, "100");
  expect(capacity.getAttribute("aria-invalid")).not.toBe("true");
  fireEvent.click(generateButton(planner));
  const option = await planner.findByTestId("race-plan-option");
  expect(option.textContent).toContain("Pace not yet learned");
  expect(option.textContent).toContain("Total race time is not estimated yet");
  expect(option.textContent).toContain("Pit time from settings");
  expect(within(option).getByRole("button", { name: /Choose strategy/ }).getAttribute("aria-pressed")).toBe("true");
});

test("E21 the planner refuses a minimum above the maximum and blocks Generate and Save", async () => {
  const { planner } = await openPlan();
  type(planner.getByLabelText("Minimum pit stops"), "2");
  type(planner.getByLabelText("Maximum pit stops"), "1");
  expect(planner.getByText("Minimum pit stops cannot exceed maximum pit stops")).toBeDefined();
  expect(planner.getByLabelText("Minimum pit stops").getAttribute("aria-invalid")).toBe("true");
  expect(generateButton(planner).disabled).toBe(true);
  expect(button("Save changes").disabled).toBe(true);
  type(planner.getByLabelText("Maximum pit stops"), "2");
  expect(generateButton(planner).disabled).toBe(false);
  expect(button("Save changes").disabled).toBe(false);
});

test("E1 the recommended option loads first and choosing another loads its stints", async () => {
  const { planner } = await openPlan(racePlan(), {
    "POST /api/race-plans/optimize": {
      plans: [
        rankedPlan([4, 7, 10], { label: "2 stops", deltaSeconds: 3.25, projection: { confidence: "low" } }),
        rankedPlan([6, 10], { label: "1 stop", tags: ["recommended", "fastest"], stopWindows: [{ earliest: 5, ideal: 6, latest: 7 }] }),
      ],
      forecastSource: "none",
    },
  });
  fireEvent.click(generateButton(planner));
  const [slower, recommended] = await planner.findAllByTestId("race-plan-option");
  const choose = (row: HTMLElement) => within(row).getByRole("button", { name: /Choose strategy/ });
  expect(recommended!.dataset.selected).toBe("true");
  expect(choose(slower!).getAttribute("aria-pressed")).toBe("false");
  await waitFor(() => expect(endLaps(planner)).toEqual(["6", "10"]));
  expect(within(slower!).getByTestId("option-delta").textContent).toContain("+3.250 s");
  expect(within(recommended!).getByTestId("option-stint-bar").textContent).toContain("Stop lap 6");
  expect(within(slower!).getByTestId("option-confidence").textContent).not.toBe(within(recommended!).getByTestId("option-confidence").textContent);
  fireEvent.click(choose(slower!));
  expect(slower!.dataset.selected).toBe("true");
  expect(choose(slower!).getAttribute("aria-pressed")).toBe("true");
  expect(choose(recommended!).getAttribute("aria-pressed")).toBe("false");
  expect(endLaps(planner)).toEqual(["4", "7", "10"]);
});

test("E3 forecast conditions are labelled on the option and stint until the driver sets them", async () => {
  const stints = [planStint(5, { expectedConditions: "dry" }), planStint(10, { expectedConditions: "wet", compounds: ["wet", "wet", "wet", "wet"] })];
  const { api, planner } = await openPlan(racePlan({ gameId: "f1-2025" }), {
    "POST /api/race-plans/optimize": { plans: [{ ...rankedPlan([5, 10]), stints, conditionsSource: ["forecast", "forecast"] }], forecastSource: "game" },
  });
  const conditions = () => planner.getAllByLabelText<HTMLSelectElement>("Expected conditions");
  fireEvent.click(generateButton(planner));
  const option = await planner.findByTestId("race-plan-option");
  expect(option.textContent).toContain("Wet · from forecast");
  await waitFor(() => expect(conditions().map(({ value }) => value)).toEqual(["dry", "wet"]));
  expect(planner.getAllByTestId("conditions-from-forecast")).toHaveLength(2);
  fireEvent.change(conditions()[0]!, { target: { value: "damp" } });
  expect(planner.getAllByTestId("conditions-from-forecast")).toHaveLength(1);
  fireEvent.click(generateButton(planner));
  await waitFor(() => expect(api.count("POST /api/race-plans/optimize")).toBe(2));
  const { input } = api.bodies("POST /api/race-plans/optimize")[1] as { input: RacePlanInput };
  expect(input.stints[0]!.expectedConditions).toBe("damp");
});

test("AF5 the planner names each invalid field and blocks Save until it is fixed", async () => {
  const { planner } = await openPlan();
  const name = planner.getByLabelText("Plan name");
  type(name, " ");
  expect(planner.getByText("Enter a plan name.")).toBeDefined();
  expect(button("Save changes").disabled).toBe(true);
  type(name, "x".repeat(121));
  expect(planner.getByText("Plan name must be 120 characters or fewer.")).toBeDefined();
  type(name, "Named");
  expect(name.getAttribute("aria-invalid")).toBeNull();
  expect(button("Save changes").disabled).toBe(false);
});

test("AF7 Apply FL to all and Copy previous stint fill the four tires", async () => {
  const mixed = planStint(5, { compounds: ["soft", "hard", null, "medium"] });
  const { planner } = await openPlan(racePlan({ stints: savedStints(mixed, planStint(10, { compounds: [null, null, null, null] })) }));
  const compounds = (stint: number) => within(planner.getByRole("group", { name: `Stint ${stint}` })).getAllByLabelText<HTMLSelectElement>(/^(FL|FR|RL|RR) /).map((select) => select.value);
  fireEvent.click(planner.getByRole("button", { name: "Copy previous stint" }));
  expect(compounds(2)).toEqual(["soft", "hard", "", "medium"]);
  fireEvent.click(planner.getAllByRole("button", { name: "Apply FL to all" })[0]!);
  expect(compounds(1)).toEqual(["soft", "soft", "soft", "soft"]);
  expect(compounds(2)).toEqual(["soft", "hard", "", "medium"]);
});

test("AF10 keeping tires at a stop says they are carried, locks their compounds and saves the choice", async () => {
  const { planner, api } = await openPlan(racePlan(), { "PUT /api/race-plans/plan-1": (body: unknown) => racePlan({ stints: savedStints(...(body as RacePlanInput).stints) }) });
  const carried = "Tires carried over from the previous stint";
  const second = within(planner.getByRole("group", { name: "Stint 2" }));
  const toggle = second.getByLabelText<HTMLInputElement>("Change tires at this stop");
  expect(within(planner.getByRole("group", { name: "Stint 1" })).queryByLabelText("Change tires at this stop")).toBeNull();
  expect(toggle.checked).toBe(true);
  expect(second.queryByText(carried)).toBeNull();
  fireEvent.click(toggle);
  expect(second.getByText(carried)).toBeDefined();
  expect(second.getByLabelText<HTMLSelectElement>(/^FL /).disabled).toBe(true);
  click("Save changes");
  await waitFor(() => expect(planner.getAllByRole("status").map((status) => status.textContent)).toContain("Plan saved."));
  expect((api.bodies("PUT /api/race-plans/plan-1")[0] as RacePlanInput).stints.map(({ changeTires }) => changeTires)).toEqual([undefined, false]);
  fireEvent.click(toggle);
  expect(second.queryByText(carried)).toBeNull();
});

test("S2 Stop using in race clears the saved combination even after the draft moves to another track", async () => {
  const { planner, api } = await openPlan(racePlan(), { "PUT /api/race-plans/active": { plan: null } });
  fireEvent.click(planner.getByRole("combobox", { name: "Track" }));
  fireEvent.click(await screen.findByRole("option", { name: "Other Ring · Short" }));
  await waitFor(() => expect(planner.getByRole<HTMLInputElement>("combobox", { name: "Track" }).value).toBe("Other Ring · Short"));
  click("Stop using in race");
  await waitFor(() => expect(api.bodies("PUT /api/race-plans/active")).toEqual([{ gameId, carId, trackId, planId: null }]));
});
