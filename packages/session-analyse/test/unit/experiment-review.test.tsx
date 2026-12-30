import { answerRequests, controlLabels, renderWithQueries, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import type { ExperimentVersionSummary } from "@raceiq/shared/racing/experiments/summary";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { ComponentProps } from "react";
import type { ReviewExperiment } from "../../contracts/ui";
import { ExperimentReviewDashboard } from "../../ui/ExperimentReviewDashboard";
import { lapMeta, sessionRoutes } from "../support/review-page";

afterEach(() => mock.restore());

const CORNER = { wearPerLap: 1.5, coreTempC: 85, pressurePsi: 27, peakBrakeTempC: null };
const VERSION: ReviewExperiment = { version: 2, label: "Softer rear ARB", kind: "setup", experimentId: 5, appliedChanges: null };

const lap = (number: number, experimentOuting: number | null, extra: Partial<LapMeta> = {}) => lapMeta(100 + number, { gameId: "acc", lapTime: 90 + number / 10, experimentOuting, ...extra });
const LAPS = [1, 2, 3, 4].map((number) => lap(number, 1)).concat([5, 6, 7].map((number) => lap(number, 2)));

const summary = (versionId: number, laps: LapMeta[], extra: Partial<ExperimentVersionSummary> = {}): ExperimentVersionSummary => ({
  versionId, lapIds: laps.map(({ id }) => id), bestLapSec: 90.1, averageLapSec: 90.4, sectorAveragesSec: [30, 30, 30.4], fuelPerLap: 2.4, topSpeedMps: null,
  corners: { FL: CORNER, FR: CORNER, RL: CORNER, RR: CORNER }, ...extra,
});

async function openDashboard(props: Partial<ComponentProps<typeof ExperimentReviewDashboard>> = {}, address = "/", routes: Record<string, object> = {}) {
  const laps = props.laps ?? LAPS;
  const calls = answerRequests(sessionRoutes(laps, routes));
  const root = createRootRoute({ component: () => <ExperimentReviewDashboard gameId="acc" laps={laps} test={VERSION} {...props} /> });
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: [address] }) });
  await router.load();
  const page = renderWithQueries(<ControlLabelsProvider labels={controlLabels}><GameRouteProvider value="acc"><RouterProvider router={router} /></GameRouteProvider></ControlLabelsProvider>);
  return { ...page, calls, router };
}

const lapList = async () => within(await screen.findByRole("region", { name: "Laps by run" }));
const rowText = (name: RegExp) => screen.getByRole("rowheader", { name }).closest("tr")!.textContent;

test("laps are grouped by run, and a lap opens on the map by mouse and by keyboard", async () => {
  const { user, calls } = await openDashboard({ laps: [lap(8, null), ...LAPS] });
  const list = await lapList();
  expect(list.getAllByRole("heading").map(({ textContent }) => textContent)).toEqual(["Laps", "Run 1", "Run 2"]);
  expect(within(list.getByRole("region", { name: "Run 2" })).getAllByRole("button")).toHaveLength(3);
  expect(await screen.findByRole("region", { name: "Lap 1, Best" })).toBeDefined();

  for (const number of [2, 3, 4, 5, 6, 7]) {
    await user.click(list.getByRole("button", { name: new RegExp(`^Lap ${number}`) }));
    expect((await screen.findByRole("region", { name: `Lap ${number}` })).textContent).toContain(`1:30.${number}00`);
    await waitFor(() => expect(calls.some(({ path, body }) => path === "/api/laps/aligned-telemetry" && body.ids.includes(100 + number))).toBe(true));
  }

  list.getByRole("button", { name: /^Lap 4/ }).focus();
  await user.keyboard("{Enter}");
  expect(await screen.findByRole("region", { name: "Lap 4" })).toBeDefined();
  expect(list.getByRole("button", { name: /^Lap 4/ }).getAttribute("aria-pressed")).toBe("true");
});

test("an excluded lap in the address gives way to the best lap left", async () => {
  const excluded = lap(1, 1, { experimentExcluded: true, experimentExcludedSource: "manual" });
  await openDashboard({ laps: [excluded, ...LAPS.slice(1)] }, "/?lap=101");
  expect(await screen.findByRole("region", { name: "Lap 2, Best" })).toBeDefined();
  expect((await lapList()).getByRole<HTMLButtonElement>("button", { name: /^Lap 1/ }).disabled).toBe(true);
});

test("a version compares with the one it was made from, and a base version does not", async () => {
  const baseLaps = [11, 12].map((number) => lap(number, 1));
  const baseline = { version: 1, label: "Base setup", laps: baseLaps, summary: summary(1, baseLaps, { bestLapSec: 90.6, averageLapSec: 90.9, fuelPerLap: 2.5 }), significance: "significant" as const };
  const compared = await openDashboard({ summary: summary(2, LAPS), baseline });
  const beforeAndAfter = await screen.findByRole("button", { name: "Before and after" });
  await compared.user.click(beforeAndAfter);
  expect(beforeAndAfter.getAttribute("aria-pressed")).toBe("true");
  expect(rowText(/^Fuel\/lap/)).toBe("2.50Fuel/lap, L−0.102.40");
  expect(rowText(/^Top Speed/)).toContain("—");
  expect(screen.getByRole("region", { name: "Where it gained" }).textContent).toContain("Clear difference");
  compared.unmount();

  await openDashboard({ summary: summary(2, LAPS) });
  expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Before and after" })).disabled).toBe(true);
});

test("equal issues of a lap are one line with their count and worst value", async () => {
  const understeer = (value: string, severity: string, distanceFrac: number) => ({ kind: "understeer", severity, distanceFrac, detail: `Understeer on mid (Δ${value} rad)` });
  const lockup = { kind: "brake-lockup", severity: "critical", detail: "Wheel lockup under braking (entry)" };
  await openDashboard({}, "/", {
    "GET /api/laps/101/issues": [
      understeer("0.032", "warn", 0.1), understeer("0.126", "critical", 0.2), understeer("0.026", "warn", 0.3), { ...lockup, distanceFrac: 0.4 }, { ...lockup, distanceFrac: 0.6 },
      { kind: "tyre-pressure", severity: "warn", detail: "FR pressure -1.9 psi vs target" },
    ],
  });
  const card = within((await screen.findAllByRole("region", { name: "What you changed" }))[0]!);
  expect(await card.findByRole("button", { name: "Understeer on mid, 3 times, worst Δ0.126 rad" })).toBeDefined();
  expect(card.getAllByRole("button").map(({ textContent }) => textContent)).toEqual(["Understeer on mid, 3 times, worst Δ0.126 rad", "Wheel lockup under braking (entry), 2 times"]);
  expect(card.getByText("FR pressure -1.9 psi vs target")).toBeDefined();
  expect(card.getByRole("heading", { name: "Issues" }).nextElementSibling!.textContent).toBe("6");
});

test("a version without a clean lap shows no zeros, and a figure the game does not send shows a dash", async () => {
  await openDashboard({ laps: [lap(1, 1, { isValid: false })], summary: summary(2, [], { bestLapSec: null, averageLapSec: null, sectorAveragesSec: null, fuelPerLap: null }) });
  const result = await screen.findByRole("region", { name: "This version" });
  expect(result.textContent).toContain("No clean laps yet");
  expect(result.textContent).not.toMatch(/\d/);
  expect(screen.getByText("Fuel/lap").nextElementSibling!.textContent).toBe("—");
});
