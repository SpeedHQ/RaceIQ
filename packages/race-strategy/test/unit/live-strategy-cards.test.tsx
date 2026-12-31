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
import { StrategyDetails } from "../../ui/StrategyDetails";
import { carId, fakeApi, gameId, renderRouted, restoreApi, trackId } from "../support/planner-ui";
import { four, rate, strategySnapshot } from "../support/strategy-ui";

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

test("without a plan the timeline says so and leaves the race plan button to the header", async () => {
  renderRouted(<><RacePlanControls view={view()} pit={pit} /><RaceTimelineCard view={view()} pit={pit} /></>);
  const card = await screen.findByTestId("race-timeline");
  expect(card.textContent).toContain("No plan loaded.");
  expect(screen.getAllByRole("button", { name: "Race plan" })).toHaveLength(1);
  expect(within(card).queryByRole("button")).toBeNull();
  expect(rows("finish")).toEqual([]);
});

test("fuel and wear the game does not send are named, never shown as zero", async () => {
  const silent = view({ fuel: {}, tires: {} });
  const noFuel = { ...pit, fuelLapsRemaining: null, pitInLaps: null, limitedBy: null } as LivePitData;
  const notSent = `Not sent by ${getGame(gameId).shortName}`;
  renderRouted(<><PitCallCard view={silent} pit={noFuel} /><RaceTimelineCard view={silent} pit={noFuel} /><StrategyDetails view={silent} pit={noFuel} /></>);
  const call = await screen.findByTestId("pit-call");
  expect(call.textContent).toContain(notSent);
  expect(call.textContent!.replace(notSent, "")).not.toMatch(/\d/);
  expect(rows("fuel")[0]).toContain(notSent);
  expect(screen.getByTestId("live-tires").textContent).toContain(notSent);
});

test("a strategy that could not be saved warns in the details", async () => {
  const strategy = { sessionId: 7, driverKey: "local-player", stintId: "s1", revision: 1, historyRevision: 1, fuel: rate(0.05, "tankFraction/lap"), tires: four(rate(0.01, "wearFraction/lap")), baseline: null, persistence: "error" as const };
  renderRouted(<StrategyDetails view={view()} pit={{ ...pit, strategy }} />);
  expect((await screen.findByTestId("strategy-persistence-error")).getAttribute("role")).toBe("alert");
});
