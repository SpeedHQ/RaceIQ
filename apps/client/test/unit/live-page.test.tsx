import { act, answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { telemetryStore, type TelemetryState } from "@raceiq/client-platform/stores/telemetry";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { fakeSectors } from "@raceiq/overlays/sample-telemetry";
import type { GameId } from "@raceiq/shared/games/ids";
import { EngineerVoiceProvider } from "@raceiq/live-engineer/ui";
import { LivePage } from "../../src/components/live/LivePage";
import { fakeForzaSemanticFixture, fakeIRacingSemanticFixture } from "../../src/stories/fakeData";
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
const openLive = (gameId?: GameId) => renderPage(() => <EngineerVoiceProvider><LivePage gameId={gameId} /></EngineerVoiceProvider>, { path: gameId === "iracing" ? "/iracing/live" : "/live" });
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

test("the page waits again when Le Mans Ultimate stops sending during a session", async () => {
  await openLive("lmu");
  receive({ ...fakeForzaSemanticFixture.view, simulator: "lmu" });
  expect(screen.getByTestId("live-delta")).toBeDefined();
  act(() => telemetryStore.actions.setLmuLiveContext({
    schemaVersion: 1,
    key: { sessionKey: "test", captureSequence: "2", frameTime: { domain: "session", milliseconds: 2000 } },
    playerVehicleId: null, status: "unavailable", supplemental: [],
  }));
  expect(screen.queryByTestId("live-delta")).toBeNull();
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
  const button = () => screen.queryByRole("button", { name: new RegExp(`^${m.settings_ocr_title()}`) });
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

test("the header shows Forza's race length once the lap counter on screen is read", async () => {
  await openLive("fm-2023");
  const { view } = fakeForzaSemanticFixture;
  const lap = (view.timing.lapNumber ?? 0) + 1;
  receive(view, { pit: { raceLapsRemaining: 10, raceLapsRemainingSource: "laps" } as TelemetryState["pit"] });
  expect(screen.getByText(`${lap}/${lap + 9}`)).toBeDefined();
  receive(view, { pit: { raceLapsRemaining: null, raceLapsRemainingSource: null } as TelemetryState["pit"] });
  expect(screen.queryByText(`${lap}/${lap + 9}`)).toBeNull();
});

test("the header shows the practice time and the tires that were read from the game screen", async () => {
  await openLive("fm-2023");
  const { view } = fakeForzaSemanticFixture;
  const frame = (context: object) => ({ telemetryFrame: { receivedAtMs: Date.now(), context } }) as Partial<TelemetryState>;
  receive(view, frame({ practiceTimeLeftS: 740, tireCompound: "wet" }));
  expect(screen.getByText("12:20")).toBeDefined();
  expect(screen.getByText("Wet")).toBeDefined();
  receive(view, frame({}));
  expect(screen.queryByText("12:20")).toBeNull();
  expect(screen.queryByText("Wet")).toBeNull();
});
