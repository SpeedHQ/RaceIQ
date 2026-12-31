import { act, fireEvent, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import type { GameId } from "@raceiq/shared/games/ids";
import type { RacePlanInput } from "@raceiq/shared/racing/strategy/race-plan";
import { RaceStrategiesPage } from "../../ui/RaceStrategiesPage";
import { button, carId, evidenceFrom, fakeApi, historyRate, ownSession, pageRoutes, racePlan, rankedPlan, renderRouted, restoreApi, stintSummary, trackId, type } from "../support/planner-ui";

afterEach(() => { restoreApi(); act(() => telemetryStore.actions.clearTelemetry()); });

const evidenceRoute = "GET /api/race-plans/generation-evidence";
const optimizeRoute = "POST /api/race-plans/optimize";
const lmuStint = stintSummary({
  gameId: "lmu", fuelUnit: "L", fuel: historyRate(1, "L/lap"), measuredFuelUsed: 6, virtualEnergy: historyRate(0.1, "energyFraction/lap"),
  compatibility: { ...stintSummary().compatibility, virtualEnergySemanticVersion: "energy-v1" },
});

async function openGenerator(gameId: GameId, stint = stintSummary()) {
  const api = fakeApi(pageRoutes([], {
    "GET /api/sessions": [ownSession(7, { gameId })],
    "GET /api/sessions/7/stints": { stints: [stint] },
    [evidenceRoute]: evidenceFrom(stint),
    [optimizeRoute]: (body: unknown) => {
      const { stints } = (body as { input: RacePlanInput }).input;
      return { plans: [{ ...rankedPlan(stints.map(({ endLap }) => endLap)), stints }], forecastSource: "none" };
    },
    "POST /api/race-plans": (body: unknown) => {
      const input = body as RacePlanInput;
      return racePlan({ ...input, id: "saved-1", stints: input.stints.map((saved) => ({ ...saved, evidence: null })) });
    },
  }));
  renderRouted(<RaceStrategiesPage gameId={gameId} />);
  fireEvent.click(await screen.findByRole("button", { name: "Generate race plan" }));
  await screen.findByTestId("generation-evidence");
  const form = within(screen.getByTestId("race-strategy-generator"));
  const generate = async () => {
    fireEvent.click(form.getByRole("button", { name: "Generate race plan" }));
    return within(await screen.findByTestId("race-strategy-planner"));
  };
  const pickCar = async (name: string) => {
    fireEvent.click(form.getByRole("combobox", { name: "Car" }));
    fireEvent.click(await screen.findByRole("option", { name }));
  };
  return { api, form, generate, pickCar };
}

test("AF4 the live tank capacity fills in, a typed one survives a weather change, and another car empties it", async () => {
  telemetryStore.setState((state) => ({ ...state, telemetryView: { simulator: "lmu", identity: { carId, trackId }, fuel: { capacity: 100 } } as unknown as typeof state.telemetryView }));
  const { api, form, pickCar } = await openGenerator("lmu", lmuStint);
  const capacity = () => form.getByLabelText<HTMLInputElement>(/^Fuel tank capacity/);
  expect(capacity().value).toBe("100");
  type(capacity(), "80");
  fireEvent.change(form.getByLabelText("Weather"), { target: { value: "dry" } });
  await waitFor(() => expect(api.calls.filter(({ route }) => route === evidenceRoute).at(-1)!.query.weather).toBe("dry"));
  await screen.findByTestId("generation-evidence");
  expect(capacity().value).toBe("80");
  await pickCar("Other Car");
  expect(capacity().value).toBe("");
  await pickCar("Test Car");
  expect(capacity().value).toBe("100");
});

test("E1 the LMU energy reserve goes into the request and the plan shows the energy each stint needs", async () => {
  const { api, form, generate } = await openGenerator("lmu", lmuStint);
  type(form.getByLabelText("Plan name"), "Energy");
  type(form.getByLabelText("Total laps"), "12");
  type(form.getByLabelText(/^Fuel tank capacity/), "100");
  type(form.getByLabelText("Virtual energy reserve (%)"), "10");
  const planner = await generate();
  const { input } = api.bodies(optimizeRoute)[0] as { input: RacePlanInput };
  expect(input.generation?.energyReserveFraction).toBe(0.1);
  expect(input.stints.map(({ endLap }) => endLap)).toEqual([6, 12]);
  await waitFor(() => expect(planner.getAllByTestId("race-plan-required-energy").map((item) => item.textContent)).toEqual([expect.stringContaining("60.0"), expect.stringContaining("60.0")]));
});

test("G1 a timed dry race asks for dry evidence and is saved with its duration and weather", async () => {
  const { api, form, generate } = await openGenerator("fm-2023");
  fireEvent.change(form.getByLabelText("Weather"), { target: { value: "dry" } });
  await waitFor(() => expect(api.calls.filter(({ route }) => route === evidenceRoute).at(-1)!.query).toMatchObject({ gameId: "fm-2023", carId, trackId, weather: "dry" }));
  await screen.findByTestId("generation-evidence");
  type(form.getByLabelText("Plan name"), "Timed");
  fireEvent.change(form.getByLabelText("Race length"), { target: { value: "time" } });
  type(form.getByLabelText("Race time (minutes)"), "30");
  type(form.getByLabelText(/^Fuel tank capacity/), "100");
  await generate();
  fireEvent.click(button("Save plan"));
  await waitFor(() => expect(api.count("POST /api/race-plans")).toBe(1));
  expect(api.bodies("POST /api/race-plans")[0]).toMatchObject({
    totalLaps: 20, weather: "dry", raceLength: { mode: "time", durationSeconds: 1_800, averageLapSeconds: 90 },
  });
});
