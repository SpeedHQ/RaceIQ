import { screen, waitFor, within } from "@raceiq/test-dom";
import type { SemanticLapTelemetry } from "@raceiq/lap-replay-contracts";
import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import { afterEach, expect, mock, test, spyOn } from "bun:test";
import { openSpectate } from "../support/spectate-session";
import { INSIGHTS, TELEMETRY } from "../support/workspace-dock";

afterEach(() => {
  mock.restore();
  localStorage.clear();
});

const SLIDING = { channels: { "tires.normalized-tire-slip-angle": (index: number) => [index / 100, index / 100, 0.3, 0.3] } };

test("the balance readout matches the balance chart for both cars and changes with the driving", async () => {
  const { container, user, seek } = await openSpectate({ docked: [TELEMETRY], recordings: { a: SLIDING, b: SLIDING } });
  await user.click(screen.getByRole("tab", { name: "Dynamics" }));
  const chart = container.querySelector<HTMLElement>("[data-channel-id='derived.balance'] canvas")!;
  const group = screen.getByRole("group", { name: "Balance" });
  const readings: string[] = [];
  for (const seconds of [2, 5, 9]) {
    seek(seconds);
    for (const side of ["A", "B"] as const) {
      const output = within(group).getByLabelText(`${side} Balance`);
      expect(output.textContent).toMatch(/^(neutral|understeer|oversteer)$/i);
      expect(chart.dataset[`current${side}`]).toBe(Number(output.dataset.balanceValue).toFixed(2));
      readings.push(output.dataset.balanceValue!);
    }
  }
  expect(new Set(readings).size).toBeGreaterThan(1);
});

test("a hole in a recording shows no speed, balance or time for that car, and the values return after it", async () => {
  const { container, clock, user, seek, lock } = await openSpectate({
    docked: [TELEMETRY], recordings: { a: SLIDING, b: SLIDING },
    edit: (lap: SemanticLapTelemetry) => { if (lap.lapId === 1) lap.envelopes = lap.envelopes.filter((_, index) => index < 50 || index > 60); },
  });
  await user.click(screen.getByRole("tab", { name: "Dynamics" }));
  await user.click(lock());
  const speed = () => container.querySelector<HTMLElement>("[data-channel-id='motion.speed'] canvas")!.dataset;
  const balance = () => screen.getByLabelText("A Balance").textContent;
  seek(5.5);
  expect([clock().aTime, speed().currentA, balance()]).toEqual(["", "—", "—"]);
  expect(clock().bTime).not.toBe("");
  expect(speed().currentB).not.toBe("—");
  seek(7);
  expect(Number(clock().aTime)).toBeCloseTo(7, 1);
  expect(speed().currentA).not.toBe("—");
  expect(balance()).not.toBe("—");
});

test("a finding jumps to the recorded frame of the lap it belongs to and stays paused", async () => {
  const finding = (frame: number, label: string) => ({ frameIndices: [frame], id: label, type: "bottoming", label, detail: "Hard landing", severity: "warning", category: "suspension" }) as unknown as LapInsight;
  const { clock, user, press } = await openSpectate({
    docked: [INSIGHTS],
    edit: (lap) => { lap.insights = [finding(lap.lapId === 1 ? 30 : 80, `Bottomed out ${lap.lapId}`)]; },
  });
  expect(screen.getByRole("heading", { name: /Suspension/ })).toBeDefined();
  spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
  await user.click(screen.getByRole("button", { name: /Bottomed out 1/ }));
  expect(Number(clock().aTime)).toBeCloseTo(3, 2);
  await user.click(screen.getByRole("tab", { name: "B" }));
  await press(screen.getByRole("button", { name: /Bottomed out 2/ }), "{Enter}");
  expect(Number(clock().bTime)).toBeCloseTo(8, 2);
  expect(clock().playing).toBe("false");
});

test("every recorded number has a chart in one of the telemetry tabs, beside the time difference", async () => {
  const { container, user } = await openSpectate({ docked: [TELEMETRY], recordings: { a: { channels: { "engine.boost": (index) => index } } } });
  const shown = new Set<string>();
  for (const tab of within(screen.getByRole("tablist", { name: "Category" })).getAllByRole("tab")) {
    await user.click(tab);
    const ids = Array.from(container.querySelectorAll<HTMLElement>("[data-channel-id]"), (row) => row.dataset.channelId!);
    expect(ids.filter((id) => id === "comparison.time-delta")).toHaveLength(1);
    for (const id of ids) shown.add(id);
  }
  expect([...shown]).toEqual(expect.arrayContaining([
    "motion.speed", "motion.acceleration-x", "motion.acceleration-z", "motion.angular-velocity-y", "inputs.brake", "inputs.accel", "inputs.steer", "inputs.gear",
    "engine.current-engine-rpm", "engine.engine-max-rpm", "engine.boost", "tires.tire-slip-ratio", "tire.temperature.surface.representative", "fuel.fuel",
  ]));
});

test("recordings that cannot be loaded show an alert, and only the light motion recording is asked for", async () => {
  const { calls } = await openSpectate({ loaded: false });
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Retry"));
  const asked = (fetch as unknown as { mock: { calls: [string, RequestInit?][] } }).mock.calls.filter(([path]) => String(path).includes("semantic-telemetry"));
  expect(calls.filter(({ path }) => path.endsWith("/semantic-telemetry")).map(({ path }) => path)).toEqual(["/api/laps/1/semantic-telemetry", "/api/laps/2/semantic-telemetry"]);
  expect(asked.every(([, init]) => new Headers(init?.headers).get("accept")?.includes("motion"))).toBe(true);
});

test("the F1 steering wheels turn with each driver's recorded steering", async () => {
  const { container, seek } = await openSpectate({ gameId: "f1-2025" });
  const turns = () => Array.from(container.querySelectorAll("[data-replay-steering-wheel]"), (wheel) => /rotate\((-?[\d.]+)/.exec(wheel.innerHTML)?.[1]);
  seek(1);
  const first = turns();
  expect(first).toEqual([expect.any(String), expect.any(String)]);
  expect(first[0]).not.toBe(first[1]);
  seek(5);
  expect(turns()[0]).not.toBe(first[0]);
  expect(turns()[1]).not.toBe(first[1]);
});
