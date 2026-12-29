import { act, screen, within } from "@raceiq/test-dom";
import { expect, test } from "bun:test";
import { useState } from "react";
import { CornerRepeatabilityCard } from "../../src/components/driver/CornerRepeatabilityCard";
import type { CornerRepeatabilityState } from "../../src/components/driver/corner-repeatability";
import { renderPage } from "../support/app-page";
import { cornerAnalysis, cornerStatus, driverTurn } from "../support/driver-overview";

const NO_TURNS = cornerAnalysis([]);
const button = () => screen.queryByRole("button", { name: /^Analyse / });
const lines = () => screen.getAllByRole("listitem").map((item) => item.textContent!);

async function renderCard(overrides: Partial<CornerRepeatabilityState>, unit: "metric" | "imperial" = "metric") {
  const presses: string[] = [];
  const corners: CornerRepeatabilityState = {
    status: cornerStatus(), analysis: NO_TURNS, unavailable: false, recording: false, starting: false, loadFailed: false,
    onStart: () => presses.push("start"), onRetry: () => presses.push("retry"), ...overrides,
  };
  const page = await renderPage(() => <CornerRepeatabilityCard corners={corners} />, { path: "/f125/driver", settings: { unit } });
  return { ...page, presses };
}

test.each<[string, Partial<CornerRepeatabilityState>, string]>([
  ["the status has not loaded", { status: null, analysis: null }, "Loading..."],
  ["no lap qualifies", { status: cornerStatus({ eligibleSessions: 0, builtSessions: 0 }) }, "Drive some valid laps first."],
  ["turns lack passes", {}, "Not enough laps yet. A turn needs 5 passes from 2 sessions."],
  ["no track has corners", { analysis: cornerAnalysis([], { coverage: { eligibleLaps: 9, measuredLaps: 0 } }) }, "These tracks have no corner data yet."],
  ["the build state is unavailable", { status: cornerStatus({ state: "unavailable", builtSessions: 0 }) }, "Corner analysis is not available on this computer."],
  ["the server answered unavailable", { unavailable: true, status: cornerStatus({ builtSessions: 0 }) }, "Corner analysis is not available on this computer."],
])("when %s, the card says so and offers no button", async (_name, state, text) => {
  await renderCard(state);
  expect(screen.getByText(text)).toBeDefined();
  expect(button()).toBeNull();
  expect(screen.queryByRole("listitem")).toBeNull();
});

test("coverage stays visible without a measured turn, and is left out when nothing can be measured", async () => {
  const coverage = { eligibleLaps: 9, measuredLaps: 4 };
  const few = await renderCard({ analysis: cornerAnalysis([], { coverage }) });
  expect(screen.getByText("4 of 9 laps measured")).toBeDefined();
  few.unmount();
  const unavailable = await renderCard({ analysis: cornerAnalysis([], { coverage }), unavailable: true });
  expect(screen.queryByText(/laps measured/)).toBeNull();
  unavailable.unmount();
  await renderCard({ analysis: cornerAnalysis([], { coverage: { eligibleLaps: 0, measuredLaps: 0 } }) });
  expect(screen.queryByText(/laps measured/)).toBeNull();
});

test("waiting sessions are counted on the button, next to earlier results", async () => {
  const { user, presses, unmount } = await renderCard({ status: cornerStatus({ builtSessions: 0 }), analysis: cornerAnalysis() });
  expect(screen.getByText("Reads your recordings and uses disk space.")).toBeDefined();
  expect(lines()).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Analyse 12 sessions" }));
  expect(presses).toEqual(["start"]);
  unmount();
  await renderCard({ status: cornerStatus({ builtSessions: 11 }) });
  expect(screen.getByRole("button", { name: "Analyse 1 session" })).toBeDefined();
});

test("a running build reports finished sessions, keeps results and cannot be started again", async () => {
  const { user, presses } = await renderCard({ status: cornerStatus({ state: "building", builtSessions: 8, run: { done: 3, total: 7, failed: 0 } }), analysis: cornerAnalysis() });
  expect(screen.getByRole("status").textContent).toBe("3 of 7 sessions analysed");
  expect(lines()).toHaveLength(1);
  await user.click(button()!);
  expect(presses).toEqual([]);
});

test("the button keeps keyboard focus when its build starts and ends", async () => {
  const waiting = cornerStatus({ builtSessions: 4 });
  let show = (_: typeof waiting) => {};
  function Changing() {
    const [status, setStatus] = useState(waiting);
    show = setStatus;
    return <CornerRepeatabilityCard corners={{ status, analysis: NO_TURNS, unavailable: false, recording: false, starting: false, loadFailed: false, onStart: () => {}, onRetry: () => {} }} />;
  }
  await renderPage(Changing, { path: "/f125/driver" });
  const focused = button()!;
  focused.focus();
  act(() => show(cornerStatus({ state: "building", builtSessions: 4, run: { done: 0, total: 8, failed: 0 } })));
  expect(button()!.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(button());
  act(() => show(cornerStatus({ state: "paused", builtSessions: 6 })));
  expect(button()!.getAttribute("aria-disabled")).not.toBe("true");
  expect(document.activeElement).toBe(focused);
});

test.each<[string, Partial<CornerRepeatabilityState>]>([
  ["the build paused", { status: cornerStatus({ state: "paused", builtSessions: 4 }) }],
  ["a retry of failed sessions was refused", { status: cornerStatus({ state: "failed", builtSessions: 4, run: { done: 12, total: 12, failed: 8 } }), recording: true }],
  ["the start was refused", { status: cornerStatus({ builtSessions: 4 }), recording: true }],
])("when %s for a recording, it can be started again", async (_name, state) => {
  const { user, presses } = await renderCard(state);
  expect(screen.getByText("Paused while you are driving. Start again after your session.")).toBeDefined();
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Analyse 8 sessions" }));
  expect(presses).toEqual(["start"]);
});

test("failed sessions are counted and retried, and a failed load is loaded again", async () => {
  const failed = await renderCard({ status: cornerStatus({ state: "failed", builtSessions: 10, run: { done: 12, total: 12, failed: 2 } }) });
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("2 sessions could not be analysed.");
  await failed.user.click(within(alert).getByRole("button", { name: "Retry" }));
  expect(failed.presses).toEqual(["start"]);
  failed.unmount();

  const load = await renderCard({ status: null, analysis: null, loadFailed: true });
  expect(screen.getByRole("alert").textContent).toContain("Corner repeatability could not be loaded.");
  await load.user.click(screen.getByRole("button", { name: "Retry" }));
  expect(load.presses).toEqual(["retry"]);
});

test("turns keep the server's order and show their own evidence", async () => {
  await renderCard({ analysis: cornerAnalysis([
    driverTurn(),
    driverTurn({ trackName: "Second track", carName: "Second car", cornerIndex: 0, cornerLabel: "T1", passes: 7, sessions: 2, timeSpreadS: { current: 0.3, previous: null }, minSpeedTrendMpsPer30d: -0.5 }),
  ]) });
  expect(screen.getByText("40 of 42 laps measured")).toBeDefined();
  expect(screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual(["Example track · T4", "Second track · T1"]);
  const [first, second] = lines();
  for (const text of ["Example car · 18 passes in 4 sessions", "Time spread 0.41 s (was 0.52 s)", "Lowest speed 72 km/h, spread 7.2 km/h", "Brake release spread 11.5 m", "Throttle pickup spread 16.2 m", "Lowest speed: up 1.1 km/h per 30 days"]) expect(first).toContain(text);
  for (const text of ["Second car · 7 passes in 2 sessions", "Time spread 0.30 s", "Lowest speed: down 1.8 km/h per 30 days"]) expect(second).toContain(text);
  expect(second).not.toContain("was");
});

test("speeds and lengths follow the unit setting", async () => {
  await renderCard({ analysis: cornerAnalysis() }, "imperial");
  for (const text of ["Lowest speed 45 mph, spread 4.5 mph", "Brake release spread 37.7 ft", "Throttle pickup spread 53.1 ft"]) expect(lines()[0]).toContain(text);
});

test("a missing measurement reads as not measured, and a zero stays a zero", async () => {
  await renderCard({ analysis: cornerAnalysis([driverTurn({ brakeReleaseSpreadM: { current: null, previous: null }, throttlePickupSpreadM: { current: 0, previous: null }, minSpeedTrendMpsPer30d: null })], {
    summary: { turnsMeasured: 1, timeSpreadS: { current: 0, previous: 0.19 }, throttleRampS: { current: null, previous: null }, steeringSpreadPerS: { current: 0.08, previous: null } },
  }) });
  expect(lines()[0]).toContain("Brake release spread Not measured");
  expect(lines()[0]).toContain("Throttle pickup spread 0.0 m");
  expect(lines()[0]).not.toContain("per 30 days");
  const value = (label: string) => screen.getByText(label).nextElementSibling!.textContent;
  expect(value("Time spread per turn")).toBe("0.00 s (was 0.19 s)");
  expect(value("Time to full throttle")).toBe("Not measured");
  expect(value("Steering variation")).toBe("8.0% lock/s");
});
