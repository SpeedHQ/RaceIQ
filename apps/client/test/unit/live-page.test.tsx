import { act, answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { telemetryStore, type TelemetryState } from "@raceiq/client-platform/stores/telemetry";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { fakeF1SemanticFixture, fakeSectors, fakeSessionLaps } from "@raceiq/overlays/sample-telemetry";
import type { GameId } from "@raceiq/shared/games/ids";
import { LivePage } from "../../src/components/live/LivePage";
import { fakeAccSemanticFixture, fakeForzaSemanticFixture, fakeIRacingSemanticFixture } from "../../src/stories/fakeData";
import { renderPage } from "../support/app-page";

const initial = telemetryStore.get();

beforeEach(() => { answerRequests({}); });
afterEach(() => {
  act(() => telemetryStore.setState(() => initial));
  mock.restore();
});

function receive(view: LiveTelemetryView | null, state: Partial<TelemetryState> = {}, receivedAtMs = Date.now()) {
  act(() => telemetryStore.setState((prev) => ({ ...prev, connected: true, telemetryView: view, telemetryFrame: { receivedAtMs, context: {} }, ...state }) as TelemetryState));
}

const withLapTime = (view: LiveTelemetryView, currentLapS: number): LiveTelemetryView => ({ ...view, timing: { ...view.timing, currentLapS } });
// The shared sample leaves out suspension travel, which iRacing does send.
const iracingView: LiveTelemetryView = { ...fakeIRacingSemanticFixture.view, tires: { ...fakeIRacingSemanticFixture.view.tires, suspensionTravelM: { fl: 0.025, fr: 0.026, rl: 0.028, rr: 0.027 } } };
const openLive = (gameId?: GameId) => renderPage(() => <LivePage gameId={gameId} />, { path: gameId === "iracing" ? "/iracing/live" : "/live" });
const heading = (name: string) => screen.queryByRole("heading", { name });

test("shows each new lap time while iRacing sends, and waits again once the last frame is old", async () => {
  await openLive("iracing");
  const { view } = fakeIRacingSemanticFixture;
  const waiting = () => heading(m.iracing_live_waiting_title());
  expect(waiting()).not.toBeNull();
  for (const [seconds, text] of [[31.25, "0:31.2"], [32.5, "0:32.5"]] as const) {
    receive(withLapTime(view, seconds));
    expect(screen.getByText(text)).toBeDefined();
    expect(waiting()).toBeNull();
  }
  receive(withLapTime(view, 33.75), {}, Date.now() - 60_000);
  expect(waiting()).not.toBeNull();
  expect(screen.queryByText("0:33.7")).toBeNull();
});

test("the iRacing page waits while another game sends", async () => {
  receive(fakeForzaSemanticFixture.view);
  await openLive("iracing");
  expect(heading(m.iracing_live_waiting_title())).not.toBeNull();
});

test("labels iRacing tire readings with their last-pit age and keeps the tires that have a value", async () => {
  receive({ ...iracingView, lastPitTires: {
    carcassMiddleC: { wheels: { fl: 42, fr: null, rl: 43, rr: 44 }, unchangedForMs: 120_000 },
    wear: { wheels: { fl: 0.1, fr: 0.2, rl: 0.3, rr: 0.4 }, unchangedForMs: 3_725_000 },
  } });
  await openLive("iracing");
  const temperatures = await screen.findByRole("group", { name: m.iracing_live_last_pit_carcass() });
  for (const shown of [m.iracing_live_last_pit_reading({ age: "2:00" }), "FL42", "FR—", "RL43", "RR44"]) expect(temperatures.textContent).toContain(shown);
  const wear = screen.getByRole("group", { name: m.iracing_live_last_pit_wear() });
  for (const shown of [m.iracing_live_last_pit_reading({ age: "1:02:05" }), "FL10%", "FR20%", "RL30%", "RR40%"]) expect(wear.textContent).toContain(shown);
});

test.each([
  ["f1-2025", fakeF1SemanticFixture.view, () => [m.f1live_section_weather(), m.f1live_section_electronics(), m.f1live_section_damage(), m.f1live_section_standings()]],
  ["acc", fakeAccSemanticFixture.view, () => [m.f1live_section_damage()]],
  ["iracing", iracingView, () => [m.iracing_live_title(), m.iracing_live_motion(), m.iracing_live_suspension()]],
] as const)("%s keeps the values only it sends under the first screen", async (gameId, view, titles) => {
  receive(view, { sessionLaps: fakeSessionLaps });
  await openLive(gameId);
  const more = within(await screen.findByTestId("live-more"));
  for (const name of titles()) expect(more.getByRole("heading", { name })).toBeDefined();
});

test("shows a delta only when the server names the lap it compares with", async () => {
  const { view } = fakeForzaSemanticFixture;
  receive(view, { sectors: { ...fakeSectors, deltaToBest: -0.35 } });
  await openLive();
  const delta = () => screen.getByTestId("live-delta").textContent;
  await waitFor(() => expect(delta()).toBe("—"));
  receive(view, { sectors: { ...fakeSectors, deltaToBest: -0.35, deltaReference: "last" } });
  expect(delta()).toBe("−0.35");
  expect(heading(m.live_delta_to_last())).not.toBeNull();
  receive(view, { sectors: { ...fakeSectors, deltaToBest: 1.2, deltaReference: "best" } });
  expect(delta()).toBe("+1.20");
  expect(heading(m.live_delta_to_best())).not.toBeNull();
});

test("offers the standings setup only for a game with a readable board, on the PC that can read it", async () => {
  const button = () => screen.queryByRole("button", { name: new RegExp(`^${m.streaming_standings_title()}`) });
  const status = (state: string) => ({ "GET /api/live/screen-standings/status": () => ({ state, gameId: "ac-evo", latest: null }) });
  const statusCalls = (calls: ReturnType<typeof answerRequests>) => calls.filter(({ path }) => path.endsWith("/screen-standings/status")).length;

  const offered = answerRequests(status("off"));
  const evo = await openLive("ac-evo");
  await waitFor(() => expect(button()).not.toBeNull());
  expect(statusCalls(offered)).toBe(1);
  evo.unmount();

  const elsewhere = answerRequests(status("unsupported"));
  const remote = await openLive("ac-evo");
  await waitFor(() => expect(statusCalls(elsewhere)).toBe(1));
  expect(button()).toBeNull();
  remote.unmount();

  const other = answerRequests(status("off"));
  await openLive("f1-2025");
  expect(button()).toBeNull();
  expect(statusCalls(other)).toBe(0);
});
