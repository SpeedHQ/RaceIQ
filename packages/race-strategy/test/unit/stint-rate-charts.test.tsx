import { fireEvent, screen, within } from "@raceiq/test-dom";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { cold, four, lap, plots, points, sampledLaps, samples, stint, stintCards, stintRequests, thermalLaps } from "../support/strategy-ui";

let requests: ReturnType<typeof stintRequests>;
const open: ReturnType<typeof stintRequests>["open"] = (...args) => requests.open(...args);
beforeAll(() => { requests = stintRequests(); });
afterEach(() => requests.reset());
afterAll(() => requests.restore());

const pointCounts = () => plots().map((_, index) => points(index).length);

test("each metric plots only its measured laps, zero included, with p50 and p95 lines", async () => {
  await open([stint(1)], sampledLaps);
  expect(pointCounts()).toEqual([7, 7, 6, 7, 7]);
  expect(points(0).map((point) => Number(point.getAttribute("data-value")))).toEqual(samples);
  expect(screen.getAllByTestId("stint-p50-overlay")[0]!.textContent).toContain("3.00%/lap");
  expect(screen.getAllByTestId("stint-p95-overlay")[0]!.textContent).toContain("9.00%/lap");
  expect(screen.getAllByTestId("stint-p50-overlay")).toHaveLength(5);
});

test("a pointer away from the dots focuses the nearest lap and names a missing wheel", async () => {
  await open([stint(1)], sampledLaps);
  const last = points(0).at(-1)!;
  fireEvent.pointerMove(plots()[0]!, { clientX: Number(last.getAttribute("cx")) + 8, clientY: 2 });
  expect(last.getAttribute("aria-pressed")).toBe("true");
  const first = points(0)[0]!;
  fireEvent.pointerMove(plots()[0]!, { clientX: Number(first.getAttribute("cx")) - 8, clientY: 2 });
  expect(first.getAttribute("aria-pressed")).toBe("true");
  expect(points(1)[0]!.getAttribute("aria-pressed")).toBe("true");
  const readout = screen.getByTestId("stint-lap-readout");
  expect(within(readout).getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
    "4.00%/lap", "0.40%/lap Hard", "Not supported by this telemetry source Hard", "0.00%/lap Hard", "0.40%/lap Hard",
  ]);
});

const mixedLaps = [
  lap(1, 1, { fuel: 0, wear: [0, null, 0.003, 0.004] }),
  lap(2, 1, { fuel: null, wear: [null, 0, null, null] }),
  lap(3, 2, { fuel: 0.02, wear: [0.001, 0.002, 0.003, 0.004], compound: null }),
  lap(4, 2, { fuel: 0.02, wear: [null, null, null, null], compound: null }),
];

test("the compound filter hides tire laps but never fuel laps", async () => {
  const { container } = await open([stint(1), stint(2, { compounds: four(null) })], mixedLaps);
  const filter = screen.getByRole("combobox", { name: "Compounds" });
  expect(within(filter).getAllByRole("option").map((option) => option.textContent)).toEqual(["All", "Unknown", "Hard"]);
  expect(pointCounts()).toEqual([3, 2, 2, 2, 2]);
  fireEvent.change(filter, { target: { value: "hard" } });
  expect(pointCounts()).toEqual([3, 1, 1, 1, 1]);
  expect(points(1)[0]!.getAttribute("data-lap-id")).toBe("1");
  fireEvent.change(filter, { target: { value: "unknown" } });
  expect(pointCounts()).toEqual([3, 1, 1, 1, 1]);
  expect(points(1)[0]!.getAttribute("data-lap-id")).toBe("3");
  expect(container.innerHTML).not.toMatch(/NaN|Infinity/);
});

test("the readout shows a measured zero as a value and an unsupported wheel as text", async () => {
  await open([stint(1), stint(2)], mixedLaps);
  fireEvent.click(points(0)[0]!);
  const readout = screen.getByTestId("stint-lap-readout");
  expect(readout.textContent).toContain("0.00%/lap");
  expect(readout.textContent).toContain("Not supported by this telemetry source");
});

test("cold laps are a separate population and switching it drops the focused lap", async () => {
  await open([stint(1, cold)], thermalLaps);
  expect(points(0).map((point) => point.getAttribute("data-lap-id"))).toEqual(["2", "3"]);
  fireEvent.click(screen.getByRole("button", { name: "Cold" }));
  expect(points(0).map((point) => point.getAttribute("data-lap-id"))).toEqual(["1"]);
  fireEvent.click(points(0)[0]!);
  expect(screen.getByTestId("stint-lap-readout").textContent).toContain("4.00%/lap");
  fireEvent.click(screen.getByRole("button", { name: "Hot" }));
  expect(screen.queryByTestId("stint-lap-readout")).toBeNull();
  const details = stintCards()[0]!.querySelector("details")!;
  expect(details.textContent).toMatch(/Cold fuel: p50 4\.00%\/lap/);
  expect(details.textContent!.match(/Cold wear/g)).toHaveLength(4);
  expect(stintCards()[0]!.querySelector("section")!.textContent).toContain("2.00%/lap");
});

test("p50 and p95 lines switch off independently", async () => {
  await open([stint(1)], sampledLaps);
  fireEvent.click(screen.getByRole("checkbox", { name: "p50" }));
  expect(screen.queryAllByTestId("stint-p50-overlay")).toHaveLength(0);
  expect(screen.getAllByTestId("stint-p95-overlay")).toHaveLength(5);
});
