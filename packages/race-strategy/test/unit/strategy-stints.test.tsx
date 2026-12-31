import { act, fireEvent, screen, within } from "@raceiq/test-dom";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { useState } from "react";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import { gameStore } from "@raceiq/client-platform/stores/game";
import { StintSummaryTable } from "../../ui/StintSummaryTable";
import { StrategyStints } from "../../ui/StrategyStints";
import { renderRouted } from "../support/planner-ui";
import { cold, four, lap, points, rate, sampledLaps, stint, stintCards, stintRequests, thermalLaps } from "../support/strategy-ui";

let requests: ReturnType<typeof stintRequests>;
const open: ReturnType<typeof stintRequests>["open"] = (...args) => requests.open(...args);
beforeAll(() => { requests = stintRequests(); });
afterEach(() => requests.reset());
afterAll(() => requests.restore());

test("a card states both percentiles and the sample count of each metric", async () => {
  const tires = four(rate(0.008, "wearFraction/lap", { eligibleLaps: 7 }));
  tires[1] = rate(0.008, "wearFraction/lap", { eligibleLaps: 6 });
  await open([stint(1, { fuel: rate(0.04, "tankFraction/lap", { eligibleLaps: 7 }), tires, rateStatistics: { fuel: { p50: 0.03, p95: 0.09 }, tires: four({ p50: 0.003, p95: 0.009 }) } })], sampledLaps);
  const [fuel, wear] = stintCards()[0]!.querySelectorAll("section");
  expect(fuel!.textContent).toMatch(/p50 3\.00%\/lap.*p95 9\.00%\/lap · 7 laps/);
  expect(wear!.textContent).toContain("6 laps");
});

function SessionSwitcher() {
  const [sessionId, setSessionId] = useState(7);
  return <><button type="button" onClick={() => setSessionId(8)}>Next session</button><StrategyStints gameId="fm-2023" sessionId={sessionId} /></>;
}

test("another session starts with default filters and nothing selected", async () => {
  requests.stints.mockResolvedValue({ stints: [stint(1, cold), stint(2)] });
  requests.laps.mockResolvedValue({ laps: thermalLaps });
  renderRouted(<SessionSwitcher />);
  fireEvent.click(await screen.findByRole("button", { name: "Cold" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "p95" }));
  fireEvent.click(within(stintCards()[0]!).getByRole("checkbox"));
  fireEvent.click(points(0)[0]!);
  fireEvent.click(screen.getByRole("button", { name: "Next session" }));
  expect((await screen.findByRole("button", { name: "Hot" })).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "p95" }).checked).toBe(true);
  expect(screen.queryByTestId("stint-lap-readout")).toBeNull();
  expect(screen.getByText(/Select a lap/)).toBeTruthy();
  expect(within(stintCards()[0]!).getByRole<HTMLInputElement>("checkbox").checked).toBe(false);
});

test("two selected stints lock the third until one is released", async () => {
  await open([stint(1), stint(2), stint(3)], sampledLaps);
  const boxes = stintCards().map((card) => within(card).getByRole<HTMLInputElement>("checkbox"));
  fireEvent.click(boxes[0]!);
  expect(screen.queryByTestId("stint-comparison")).toBeNull();
  fireEvent.click(boxes[1]!);
  expect(document.activeElement).toBe(screen.getByTestId("stint-comparison"));
  expect(boxes[2]!.disabled).toBe(true);
  fireEvent.click(boxes[1]!);
  expect(screen.queryByTestId("stint-comparison")).toBeNull();
  fireEvent.click(boxes[2]!);
  expect(within(screen.getByTestId("stint-comparison")).getByRole("heading").textContent).toMatch(/1.*3/);
});

async function comparison(a: StintSummary, b: StintSummary) {
  await open([a, b], sampledLaps);
  for (const card of stintCards()) fireEvent.click(within(card).getByRole("checkbox"));
  const table = within(screen.getByTestId("stint-comparison"));
  return {
    table,
    row: (name: string) => within(table.getByRole("rowheader", { name }).closest("tr")!).getAllByRole("cell").map((cell) => cell.textContent),
  };
}

test("the comparison shows both percentiles per stint and the p50 difference", async () => {
  const { row } = await comparison(stint(1), stint(2, { rateStatistics: { fuel: { p50: 0.03, p95: 0.05 }, tires: four({ p50: 0.008, p95: 0.008 }) } }));
  expect(row("Fuel / lap")).toEqual(["p50 2.00%/lap · p95 2.00%/lap", "p50 3.00%/lap · p95 5.00%/lap", "+1.00%/lap"]);
});

test("the comparison links to the card of its first stint", async () => {
  await comparison(stint(1, { id: "7:local player:1" }), stint(2));
  const { hash } = new URL(screen.getByTestId("stint-comparison").querySelector("a")!.href, "http://localhost");
  const target = decodeURIComponent(hash.slice(1));
  expect(target).toBe("stint-7:local player:1");
  expect(stintCards().map(({ id }) => id)).toContain(target);
});

test("another compound makes only that wheel incomparable, and a missing rate has no difference", async () => {
  const tires = four({ p50: 0.008, p95: 0.008 } as { p50: number | null; p95: number | null });
  tires[1] = { p50: null, p95: null };
  const { row } = await comparison(stint(1), stint(2, { compounds: ["soft", "hard", "hard", "hard"], rateStatistics: { fuel: { p50: 0.02, p95: 0.02 }, tires } }));
  expect(row("FL")[2]).toMatch(/^Not comparable/);
  expect(row("FR")[2]).toMatch(/^Difference unavailable/);
  expect(row("RL")[2]).toBe("0.00%/lap");
  expect(row("Fuel / lap")[2]).toBe("0.00%/lap");
});

test("Forza stints with another performance index are not comparable", async () => {
  const { row } = await comparison(stint(1), stint(2, { pi: 700 }));
  expect(row("Fuel / lap")[2]).toMatch(/^Not comparable/);
  expect(row("FL")[2]).toMatch(/^Not comparable/);
});

test("a game that reports litres shows litres", async () => {
  await open([stint(1, { gameId: "acc", fuelUnit: "L", measuredFuelUsed: 7.2, fuel: rate(2.4, "L/lap"), rateStatistics: { fuel: { p50: 2.4, p95: 2.4 }, tires: four({ p50: null, p95: null }) } })], sampledLaps);
  expect(stintCards()[0]!.querySelector("section")!.textContent).toContain("2.40 L/lap");
  expect(stintCards()[0]!.querySelector("details")!.textContent).toContain("7.20 L");
});

test("a session without fuel data says so and never shows a zero rate", async () => {
  const unfuelled: Partial<StintSummary> = {
    fuel: rate(0, "L/lap"), fuelUnit: "L", measuredFuelUsed: 0, coldRateStatistics: { p50: 0, p95: 0 },
    rateStatistics: { fuel: { p50: 0, p95: 0 }, tires: four({ p50: 0.008, p95: 0.008 }) },
  };
  const { container } = await open([stint(1, unfuelled), stint(2, unfuelled)], [lap(1, 1, { fuel: 0, wear: four(0.008) })]);
  expect(screen.getByText("Fuel use was not recorded for this session.")).toBeTruthy();
  expect(container.textContent).not.toMatch(/(?<![\d.])0\.00 L\/lap/);
  for (const card of stintCards()) fireEvent.click(within(card).getByRole("checkbox"));
  const table = within(screen.getByTestId("stint-comparison"));
  expect(table.getByRole("rowheader", { name: "FL" })).toBeTruthy();
  expect(table.queryAllByText(/fuel/i)).toHaveLength(0);
});

test("lap measurements show loading, then an error whose retry loads the chart", async () => {
  requests.stints.mockResolvedValue({ stints: [stint(1)] });
  const pending = Promise.withResolvers<unknown>();
  requests.laps.mockReturnValueOnce(pending.promise);
  renderRouted(<StrategyStints gameId="fm-2023" sessionId={7} />);
  const chart = within(await screen.findByTestId("stint-summary-chart"));
  expect(chart.getByText(/^Loading/)).toBeTruthy();
  pending.reject(new Error("offline"));
  await chart.findByRole("alert");
  expect(stintCards()).toHaveLength(1);
  requests.laps.mockResolvedValue({ laps: sampledLaps });
  fireEvent.click(chart.getByRole("button", { name: "Retry" }));
  expect(await chart.findAllByTestId("stint-lap-scatter-plot")).toHaveLength(5);
  expect(chart.queryByRole("alert")).toBeNull();
});

test("a session without stints says so instead of showing cards", async () => {
  requests.stints.mockResolvedValue({ stints: [] });
  requests.laps.mockResolvedValue({ laps: [] });
  renderRouted(<StrategyStints gameId="fm-2023" sessionId={7} />);
  expect(await screen.findByText("No recorded stint trends.")).toBeTruthy();
  expect(screen.queryByTestId("stint-summary-cards")).toBeNull();
});

test("a card shows m:ss.sss lap times and translated reasons", async () => {
  await open([stint(1, { exclusions: [{ reason: "invalid-lap", count: 2 }], boundary: { reason: "a-new-reason", confidence: "observed" } })], sampledLaps);
  const text = stintCards()[0]!.textContent!;
  expect(text).toContain("1:01.500");
  expect(text).not.toMatch(/\b\d+\.\d{3}\s?s\b/);
  for (const raw of ["invalid-lap", "a-new-reason", "stint-v9"]) expect(text).not.toContain(raw);
});

test("the stint table names each stint and skips one without laps", async () => {
  requests.stints.mockResolvedValue({ stints: [stint(1, { firstLapNumber: null, lastLapNumber: null }), stint(2, { firstLapNumber: 1, lastLapNumber: 3, averageLapSeconds: null, fuel: rate(0.02, "tankFraction/lap") })] });
  gameStore.setState({ gameId: "fm-2023" });
  try {
    renderRouted(<StintSummaryTable gameId="fm-2023" sources={[{ sessionId: 7, label: "Practice" }]} />);
    const table = await screen.findByRole("table");
    expect(within(table).getAllByRole("rowheader").map((row) => row.textContent)).toEqual(["Stint 2 Practice"]);
    expect(within(table).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["1–3", "—", "2.0%"]);
  } finally {
    act(() => gameStore.setState({ gameId: null }));
  }
});
