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

test("labels tire readings with their last-pit age and keeps the tires that have a value", () => {
  const lastPitTires = {
    carcassMiddleC: { wheels: { fl: 42, fr: null, rl: 43, rr: 44 }, unchangedForMs: 120_000 },
    wear: { wheels: { fl: 0.1, fr: 0.2, rl: 0.3, rr: 0.4 }, unchangedForMs: 3_725_000 },
  };
  const telemetryView = { simulator: "iracing", identity: {}, motion: { speedMps: 50 }, inputs: {}, engine: {}, fuel: {}, tires: {}, weather: {}, timing: {}, lastPitTires };
  renderWithQueries(<IRacingLiveDashboard />);
  act(() => telemetryStore.setState((state) => ({ ...state, connected: true, telemetryView, telemetryFrame: { receivedAtMs: Date.now(), context: {} } }) as unknown as TelemetryState));

  const temperatures = screen.getByRole("group", { name: m.iracing_live_last_pit_carcass() });
  expect(temperatures.textContent).toContain(m.iracing_live_last_pit_reading({ age: "2:00" }));
  for (const shown of ["FL42", "FR—", "RL43", "RR44"]) expect(temperatures.textContent).toContain(shown);
  const wear = screen.getByRole("group", { name: m.iracing_live_last_pit_wear() });
  expect(wear.textContent).toContain(m.iracing_live_last_pit_reading({ age: "1:02:05" }));
  for (const shown of ["FL10%", "FR20%", "RL30%", "RR40%"]) expect(wear.textContent).toContain(shown);
});
