import { fireEvent, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import type { RacePlanInput } from "@raceiq/shared/racing/strategy/race-plan";
import { generatorTotalLaps, RaceStrategiesPage } from "../../ui/RaceStrategiesPage";
import { button, carId, emptyReadiness, evidenceFrom, failure, fakeApi, gameId, ownSession, pageRoutes, racePlan, rankedPlan, renderRouted, restoreApi, settingsPace, stintSummary, trackId, type } from "../support/planner-ui";

afterEach(restoreApi);

const noEvidence = { baseline: null, readiness: emptyReadiness };
const evidenceRoute = "GET /api/race-plans/generation-evidence";
const optimizeRoute = "POST /api/race-plans/optimize";
const generate = () => fireEvent.click(within(generator()).getByRole("button", { name: "Generate race plan" }));
const generator = () => screen.getByTestId("race-strategy-generator");
const field = (name: string | RegExp) => within(generator()).getByLabelText<HTMLInputElement>(name);
const combo = (name: string) => within(generator()).getByRole<HTMLInputElement>("combobox", { name });

async function openGenerator(overrides: Record<string, unknown> = {}) {
  const api = fakeApi(pageRoutes([], overrides));
  const view = renderRouted(<RaceStrategiesPage gameId={gameId} />);
  fireEvent.click(await screen.findByRole("button", { name: "Generate race plan" }));
  return { api, ...view };
}

async function pick(label: string, option: string) {
  fireEvent.click(combo(label));
  fireEvent.click(await screen.findByRole("option", { name: option }));
}

test("G0 without evidence the generator names what is missing, refuses to generate and offers no manual plan", async () => {
  const { api } = await openGenerator({ [evidenceRoute]: noEvidence });
  const readiness = await screen.findByTestId("generation-readiness");
  expect(readiness.dataset.ready).toBe("false");
  expect(readiness.textContent).toContain("Not enough data to plan this race yet.");
  expect(within(readiness).getByTestId("readiness-laps").textContent).toContain("Complete at least one full lap with this car on this track.");
  generate();
  expect(within(generator()).getAllByRole("alert").map((alert) => alert.textContent)).toContain("No suitable recorded evidence. Choose another track, car, or weather condition.");
  expect(api.count(optimizeRoute)).toBe(0);
  expect(screen.queryByTestId("race-strategy-planner")).toBeNull();
  expect(screen.queryByRole("button", { name: /new plan|manual|no history/i })).toBeNull();
});

test("G0 a failed car catalogue says so and Retry loads it", async () => {
  const { api } = await openGenerator({ "GET /api/cars": () => failure() });
  const alert = await within(generator()).findByRole("alert");
  expect(alert.textContent).toContain("Could not load track and car catalogues.");
  api.routes["GET /api/cars"] = [{ id: carId, name: "Recovered Car" }];
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(combo("Car").value).toBe("Recovered Car"));
  expect(within(generator()).queryByRole("alert")).toBeNull();
});

test("G1 the newest own session picks the combination and its recorded rates show as percent per lap", async () => {
  await openGenerator({
    "GET /api/sessions": [
      ownSession(7),
      ownSession(6, { carId: "642", trackId: "6", createdAt: "2025-12-31T00:00:00.000Z" }),
      ownSession(9, { carId: "642", trackId: "6", ownership: "other" as never, createdAt: "2026-02-01T00:00:00.000Z" }),
    ],
    [evidenceRoute]: evidenceFrom(stintSummary({ compounds: [null, null, null, null] })),
  });
  const evidence = await screen.findByTestId("generation-evidence");
  expect(combo("Car").value).toBe("Test Car");
  expect(combo("Track").value).toBe("Test Ring · Full");
  expect(evidence.textContent).toContain("Completed laps: 6");
  expect(evidence.textContent).toContain("Eligible laps: 6");
  expect(evidence.textContent).toMatch(/FL · 2\.0+%\/lap/);
  expect(evidence.textContent).toMatch(/Fuel \/ lap · 10\.0+%\/lap/);
  expect(evidence.textContent).toContain("· Default");
  expect(evidence.textContent).not.toContain("Fraction");
});

test("G1 choosing another car does not borrow the first car's evidence", async () => {
  const api = fakeApi({ ...pageRoutes(), "GET /api/sessions": [ownSession(7)] });
  const answer = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => String(input).includes("generation-evidence") && String(input).includes("carId=642")
    ? Response.json(noEvidence) : answer(input, init)) as typeof fetch;
  renderRouted(<RaceStrategiesPage gameId={gameId} />);
  fireEvent.click(await screen.findByRole("button", { name: "Generate race plan" }));
  await screen.findByTestId("generation-evidence");
  expect(api.count(evidenceRoute)).toBe(1);
  await pick("Car", "Other Car");
  await waitFor(() => expect(screen.getByTestId("generation-readiness").dataset.ready).toBe("false"));
  expect(screen.queryByTestId("generation-evidence")).toBeNull();
  await pick("Car", "Test Car");
  await screen.findByTestId("generation-evidence");
  expect(screen.queryByTestId("generation-readiness")).toBeNull();
});

test("E1 the pace evidence lists each compound with its conditions", async () => {
  const cell = { wearSlope: 10, fuelSlope: null, laps: 5, validLaps: 5, standardError: 0.1, wetness: "dry" };
  await openGenerator({ "GET /api/race-strategy/pace-evidence": { ...settingsPace, cells: [
    { ...cell, compound: "dry_compound", baseLapSeconds: 60.5, confidence: "measured" }, { ...cell, compound: "soft", baseLapSeconds: 59.5, confidence: "low" },
  ] } });
  const cells = within(await screen.findByTestId("pace-evidence-cells")).getAllByRole("listitem").map((item) => item.textContent);
  expect(cells).toHaveLength(2);
  expect(cells[0]).toMatch(/^Dry .*60\.5|^Dry .*1:00\.5/);
  expect(cells[1]).toMatch(/^Soft .*59\.5/);
});

test("E3 F1 starts from the one mandatory stop", async () => {
  fakeApi(pageRoutes([], { "GET /api/sessions": [ownSession(7, { gameId: "f1-2025" })] }));
  renderRouted(<RaceStrategiesPage gameId="f1-2025" />);
  fireEvent.click(await screen.findByRole("button", { name: "Generate race plan" }));
  expect(field("Minimum pit stops").value).toBe("1");
});

test("a timed race counts the laps started before the time runs out", () => {
  const { baseline } = evidenceFrom(stintSummary({ averageLapSeconds: 90, paceLaps: 6 }));
  expect(generatorTotalLaps({ mode: "time", minutes: 30, laps: 5 }, baseline)).toBe(20);
  expect(generatorTotalLaps({ mode: "time", minutes: 31, laps: 5 }, baseline)).toBe(21);
  expect(generatorTotalLaps({ mode: "laps", minutes: 30, laps: 5 }, baseline)).toBe(5);
  expect(generatorTotalLaps({ mode: "time", minutes: null, laps: 5 }, baseline)).toBeNull();
  expect(generatorTotalLaps({ mode: "time", minutes: 30, laps: 5 }, null)).toBeNull();
});

test("AF5 generating names each invalid field and sends nothing until it is fixed", async () => {
  const { api } = await openGenerator({ [optimizeRoute]: { plans: [rankedPlan([10, 20])], forecastSource: "none" } });
  await screen.findByTestId("generation-evidence");
  const alerts = () => within(generator()).queryAllByRole("alert").map((alert) => alert.textContent);
  expect(alerts()).toEqual([]);
  generate();
  expect(alerts()).toContain("Enter a plan name.");
  expect(alerts()).toContain("Enter a tank capacity greater than 0.");
  type(field("Plan name"), "x".repeat(121));
  expect(alerts()).toContain("Plan name must be 120 characters or fewer.");
  expect(field("Plan name").getAttribute("aria-invalid")).toBe("true");
  expect(api.count(optimizeRoute)).toBe(0);
  type(field("Plan name"), "Named");
  type(field(/^Fuel tank capacity/), "100");
  expect(alerts()).toEqual([]);
  generate();
  await screen.findByTestId("race-strategy-planner");
  expect(api.bodies(optimizeRoute)[0]).toMatchObject({ input: { name: "Named", carId, trackId } });
});

test("E21 the generator refuses a minimum above the maximum number of stops", async () => {
  await openGenerator();
  await screen.findByTestId("generation-evidence");
  type(field("Minimum pit stops"), "2");
  type(field("Maximum pit stops"), "1");
  expect(screen.getByTestId("pit-stop-limit-error").textContent).toBe("Minimum pit stops cannot exceed maximum pit stops");
  expect(field("Minimum pit stops").getAttribute("aria-invalid")).toBe("true");
  expect(within(generator()).getByRole<HTMLButtonElement>("button", { name: "Generate race plan" }).disabled).toBe(true);
  type(field("Maximum pit stops"), "2");
  expect(screen.queryByTestId("pit-stop-limit-error")).toBeNull();
});

test("G2 an impossible tank is refused, a possible one opens the measured stops, and a failed save keeps them for Retry", async () => {
  let saves = 0;
  const { api } = await openGenerator({
    [optimizeRoute]: (body: unknown) => {
      const { input } = body as { input: RacePlanInput };
      return { plans: [{ ...rankedPlan(input.stints.map(({ endLap }) => endLap)), stints: input.stints }], forecastSource: "none" };
    },
    "POST /api/race-plans": (body: unknown) => {
      saves++;
      if (saves === 1) return failure();
      const input = body as RacePlanInput;
      return racePlan({ ...input, id: "saved-1", stints: input.stints.map((stint) => ({ ...stint, evidence: null, baseline: evidenceFrom(stintSummary()).baseline })) });
    },
    "GET /api/race-plans/generation-evidence": evidenceFrom(stintSummary()),
  });
  await screen.findByTestId("generation-evidence");
  type(field("Plan name"), "Measured");
  type(field("Total laps"), "12");
  type(field(/^Fuel reserve/), "1");
  type(field(/^Fuel tank capacity/), "6");
  generate();
  expect(within(generator()).getByRole("alert").textContent).toContain("No stint plan fits this tank capacity and race length.");
  expect(api.count(optimizeRoute)).toBe(0);
  type(field(/^Fuel tank capacity/), "50");
  generate();
  const planner = await screen.findByTestId("race-strategy-planner");
  const ends = () => within(planner).getAllByLabelText<HTMLInputElement>("Pit / finish lap").map((input) => input.value);
  expect(ends()).toEqual(["4", "8", "12"]);
  expect(within(planner).getAllByTestId("race-plan-refuel")).toHaveLength(2);

  fireEvent.click(button("Save plan"));
  await waitFor(() => expect(within(planner).getByRole("alert").textContent).toContain("Could not save plan"));
  expect(ends()).toEqual(["4", "8", "12"]);
  fireEvent.click(button("Retry"));
  await waitFor(() => expect(within(planner).getAllByRole("status").map((status) => status.textContent)).toContain("Plan saved."));
  const [first, second] = api.bodies("POST /api/race-plans") as RacePlanInput[];
  expect(second).toEqual(first!);
  expect(second!.stints.map(({ sourceStints }) => sourceStints)).toEqual([0, 1, 2].map(() => [{ sessionId: 7, stintId: "stint-1" }]));
});
