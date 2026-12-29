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
