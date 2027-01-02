import { act, screen, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { gameStore } from "@raceiq/client-platform/stores/game";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import { getGame } from "@raceiq/shared/games/registry";
import { PitCallCard } from "../../ui/PitCallCard";
import { RacePlanControls } from "../../ui/RacePlanControls";
import { RaceTimelineCard } from "../../ui/RaceTimelineCard";
import { FuelAndTiresCard } from "../../ui/FuelAndTiresCard";
import { carId, fakeApi, gameId, renderRouted, restoreApi, trackId } from "../support/planner-ui";
import { strategySnapshot } from "../support/strategy-ui";

beforeEach(() => { fakeApi({}); gameStore.actions.setGameId(gameId); });
afterEach(() => { restoreApi(); telemetryStore.actions.clearTelemetry(); gameStore.actions.setGameId(null); });

const pit = {
  fuelPerLap: 0.05, fuelLapsRemaining: 8, pitInLaps: 8, limitedBy: "fuel", raceLapsRemaining: null, raceLapsRemainingSource: null, fuelToFinish: null, fuelToAdd: null, pitRequired: null,
} as LivePitData;

/** Forza counts laps from 0, so lap 2 is the third lap. */
function view(overrides: Partial<Record<keyof LiveTelemetryView, unknown>> = {}) {
  return {
    simulator: gameId, sessionId: 7, identity: { carId, trackId, performanceIndex: 800 }, timing: { lapNumber: 2, lapFraction: 0.5 },
    fuel: { amount: 0.4 }, tires: { wear: { fl: 0.1, fr: 0.1, rl: 0.1, rr: 0.1 } }, session: { type: "Race" }, race: { pitStatus: "out" }, competitors: [],
    statusBySemanticId: {}, valuesBySemanticId: {}, unitsBySemanticId: {}, ...overrides,
  } as unknown as LiveTelemetryView;
}

function loadPlan() {
  act(() => telemetryStore.actions.setRaceStrategySnapshot(strategySnapshot()));
}

const rows = (kind: string) => [...screen.getByTestId("race-timeline").querySelectorAll(`dl [data-kind="${kind}"]`)].map((row) => row.textContent);

test("the pit call follows the player's own pit status, not another car's", async () => {
  loadPlan();
  const competitors = (pitStatus: string) => [{ position: 1, pitStatus }];
  const { unmount } = renderRouted(<PitCallCard view={view({ competitors: competitors("in_pit") })} pit={pit} />);
  expect((await screen.findByTestId("pit-call")).dataset.phase).toBe("before");
  unmount();
  renderRouted(<PitCallCard view={view({ race: { pitStatus: "in_pit" }, competitors: competitors("out") })} pit={pit} />);
  expect((await screen.findByTestId("pit-call")).dataset.phase).toBe("pit");
});

test("a car that lasts to the finish gets the finish flag instead of a pit call", async () => {
  const lasts = { ...pit, raceLapsRemaining: 5, raceLapsRemainingSource: "laps", pitRequired: false, pitInLaps: null, limitedBy: null } as LivePitData;
  const { unmount } = renderRouted(<PitCallCard view={view()} pit={lasts} />);
  const call = await screen.findByTestId("pit-call");
  expect(within(call).getByTestId("dot-flag")).toBeTruthy();
  expect(call.textContent).toContain("Laps to go");
  expect(call.textContent).not.toContain("Pit in");
  unmount();
  renderRouted(<PitCallCard view={view()} pit={{ ...lasts, pitRequired: true, pitInLaps: 3, limitedBy: "fuel", fuelLapsRemaining: 3 }} />);
  const stop = await screen.findByTestId("pit-call");
  expect(stop.textContent).toContain("Pit in");
  expect(within(stop).queryByTestId("dot-flag")).toBeNull();
});

test("the list names now, the stop, the fuel limit and the finish", async () => {
  loadPlan();
  renderRouted(<RaceTimelineCard view={view()} pit={pit} />);
  const card = await screen.findByTestId("race-timeline");
  expect(card.dataset.plan).toBe("plan-1");
  expect(rows("now")[0]).toContain("Lap 3");
  expect(rows("next")[0]).toContain("5");
  expect(rows("fuel")[0]).toContain("Lap 11");
  expect(rows("finish")[0]).toContain("Lap 10");
});

test("the line marks the fuel limit only when the fuel ends before the finish", async () => {
  loadPlan();
  const track = () => screen.getByTestId("race-timeline").querySelector("[aria-hidden]")!.textContent;
  const { unmount } = renderRouted(<RaceTimelineCard view={view()} pit={pit} />);
  await screen.findByTestId("race-timeline");
  expect(track()).not.toContain("Fuel limit");
  unmount();
  renderRouted(<RaceTimelineCard view={view()} pit={{ ...pit, fuelLapsRemaining: 4 }} />);
  await screen.findByTestId("race-timeline");
  expect(track()).toContain("Fuel limit");
});

test("the timeline shows the cliff and dead laps of the first tire, also when they come after the finish", async () => {
  loadPlan();
  const tireEstimates = { toCliff: [6, 3, 5, 5], toDead: [20, 12, 18, 18], wearPerLap: [0.02, 0.04, 0.03, 0.03] };
  renderRouted(<RaceTimelineCard view={view()} pit={{ ...pit, tireEstimates } as LivePitData} />);
  expect((await screen.findByTestId("race-timeline-cliff")).textContent).toContain("Lap 6");
  expect(screen.getByTestId("race-timeline-dead").textContent).toContain("Lap 15");
  expect(rows("tire-cliff")[0]).toContain("Lap 6");
  expect(rows("tire-dead")[0]).toContain("Lap 15");
});

test("tires without a wear rate have no marks", async () => {
  loadPlan();
  renderRouted(<RaceTimelineCard view={view()} pit={pit} />);
  await screen.findByTestId("race-timeline");
  expect([...rows("tire-cliff"), ...rows("tire-dead")]).toEqual([]);
});

test("each tire shows its wear per lap and the laps it lasts, and only the first to reach its cliff stands out", async () => {
  const tireEstimates = { toCliff: [6, 3.9, 5, 5], toDead: [20, 12, 18, 18], wearPerLap: [0.02, 0.041, 0.03, 0.03] };
  const worn = view({ tires: { wear: { fl: 0.1, fr: 0.24, rl: 0.1, rr: 0.1 } } });
  const { unmount } = renderRouted(<FuelAndTiresCard view={worn} pit={{ ...pit, tireEstimates } as LivePitData} />);
  const first = await screen.findByTestId("tire-FR");
  expect(first.textContent).toContain("4.1%");
  expect([...first.querySelectorAll("dd")].slice(1).map((cell) => cell.textContent)).toEqual(["3 laps", "12 laps"]);
  expect(screen.getByTestId("fuel-and-tires").querySelectorAll("[data-first]")).toHaveLength(1);
  expect(first.dataset.first).toBe("true");
  unmount();
  renderRouted(<FuelAndTiresCard view={worn} pit={pit} />);
  const unknown = await screen.findByTestId("tire-FR");
  expect(unknown.textContent).toContain("—");
  expect(screen.getByTestId("fuel-and-tires").querySelector("[data-first]")).toBeNull();
});

test("a game that sends no tire wear shows the fuel alone", async () => {
  renderRouted(<FuelAndTiresCard view={view({ tires: {} })} pit={{ ...pit, fuelLapsRemaining: 7.4 }} />);
  expect((await screen.findByTestId("fuel")).textContent).toContain("7.4");
  expect(screen.queryByTestId("tire-FL")).toBeNull();
});

test("the fuel block shows the current fuel, the use per lap and the laps left", async () => {
  renderRouted(<FuelAndTiresCard view={view()} pit={pit} />);
  const fuel = await screen.findByTestId("fuel");
  expect(within(fuel).getByRole("img")).toBeTruthy();
  expect([...fuel.querySelectorAll("dt")].map((term) => [term.textContent, term.nextElementSibling?.textContent])).toEqual([["Fuel", "40%"], ["Per lap", "5.00%"], ["Laps left", "8.0"]]);
});

test("without a plan the timeline says so and leaves the race plan button to the header", async () => {
  renderRouted(<><RacePlanControls view={view()} pit={pit} /><RaceTimelineCard view={view()} pit={pit} /></>);
  const card = await screen.findByTestId("race-timeline");
  expect(card.textContent).toContain("No plan loaded.");
  expect(screen.getAllByRole("button", { name: "Race plan" })).toHaveLength(1);
  expect(within(card).queryByRole("button")).toBeNull();
  expect(rows("finish")).toEqual([]);
});

test("fuel the game does not send is named, never shown as zero", async () => {
  const silent = view({ fuel: {}, tires: {} });
  const noFuel = { ...pit, fuelLapsRemaining: null, pitInLaps: null, limitedBy: null } as LivePitData;
  const notSent = `Not sent by ${getGame(gameId).shortName}`;
  renderRouted(<><PitCallCard view={silent} pit={noFuel} /><RaceTimelineCard view={silent} pit={noFuel} /><FuelAndTiresCard view={silent} pit={noFuel} /></>);
  const call = await screen.findByTestId("pit-call");
  expect(call.textContent).toContain(notSent);
  expect(call.textContent!.replace(notSent, "")).not.toMatch(/\d/);
  expect(rows("fuel")[0]).toContain(notSent);
  const fuel = screen.getByTestId("fuel").textContent!;
  expect(fuel).toContain(notSent);
  expect(fuel.replace(notSent, "")).not.toMatch(/\d/);
});
