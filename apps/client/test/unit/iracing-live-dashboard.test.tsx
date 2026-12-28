import { act, answerRequests, renderWithQueries, screen } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { telemetryStore, type TelemetryState } from "@raceiq/client-platform/stores/telemetry";
import { IRacingLiveDashboard } from "../../src/components/iracing/IRacingLiveDashboard";

const initial = telemetryStore.get();

beforeEach(() => { answerRequests({}); });
afterEach(() => {
  act(() => telemetryStore.setState(() => initial));
  mock.restore();
});

function receive(currentLapS: number, receivedAtMs: number) {
  const telemetryView = { simulator: "iracing", identity: {}, motion: {}, inputs: {}, engine: {}, fuel: {}, tires: {}, weather: {}, timing: { currentLapS } };
  act(() => telemetryStore.setState((state) => ({ ...state, connected: true, telemetryView, telemetryFrame: { receivedAtMs, context: {} } }) as unknown as TelemetryState));
}

test("shows each new lap time while iRacing sends, and waits again once the last frame is old", () => {
  renderWithQueries(<IRacingLiveDashboard />);
  const waiting = () => screen.queryByRole("heading", { name: m.iracing_live_waiting_title() });
  expect(waiting()).not.toBeNull();
  for (const seconds of [31.25, 32.5]) {
    receive(seconds, Date.now());
    expect(screen.getByText(formatLapTime(seconds))).toBeDefined();
    expect(waiting()).toBeNull();
  }
  receive(33.75, Date.now() - 60_000);
  expect(waiting()).not.toBeNull();
  expect(screen.queryByText(formatLapTime(33.75))).toBeNull();
});
