import { controlLabels, fireEvent, render, screen, userEvent, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import type { TrackLap } from "../../contracts/laps";
import { PacePanel } from "../../ui/track/detail/PacePanel";
import { THREE_SESSIONS } from "../support/tracks-page";

afterEach(() => mock.restore());

function openPanel(laps: TrackLap[]) {
  render(
    <ControlLabelsProvider labels={controlLabels}>
      <PacePanel laps={laps} sectorCount={3} freeRoamRuns={false} emptyMessage="No laps recorded yet" onShowLaps={() => {}} />
    </ControlLabelsProvider>,
  );
  return (testId: string) => screen.getByTestId(testId).textContent;
}

test("the headline and tiles state pace, progress and time left over the counted laps", () => {
  const text = openPanel(THREE_SESSIONS);
  expect(text("pace-scope")).toContain("8 Laps · 3 Sessions");
  expect(text("pace-best")).toContain("1:29.000");
  expect(text("pace-since-first")).toContain("−2.000");
  expect(text("pace-per-session")).toContain("−1.000");
  expect(text("pace-theoretical-total")).toBe("1:28.900");
  expect(text("pace-theoretical")).toContain("−0.100");
  expect(text("pace-tile-left-on-table")).toContain("0.100s");
  expect(text("pace-tile-consistency")).toContain("vs first session");
  expect(text("pace-consistency-chart")).toContain("±");
  expect(text("pace-sector-S1")).toContain("+");
  expect(text("pace-sector-S1")).not.toContain("28.800");
});

test("the chart plots counted laps or sessions, and points at the one under the cursor", async () => {
  const text = openPanel(THREE_SESSIONS);
  const user = userEvent.setup();
  const chart = screen.getByTestId("pace-chart");
  const plotted = () => [within(chart).queryAllByTestId("pace-chart-lap").length, within(chart).queryAllByTestId("pace-chart-session").length];
  const pointAtChart = () => fireEvent.pointerMove(chart.parentElement!, { clientX: 10 });
  chart.parentElement!.getBoundingClientRect = () => new DOMRect(0, 0, 600, 160);
  expect(plotted()).toEqual([8, 0]);
  expect(within(chart).getAllByTestId("pace-chart-p95")).toHaveLength(1);
  pointAtChart();
  expect(text("pace-chart-tooltip")).toContain("Lap 1");
  await user.click(screen.getByRole("button", { name: "Sessions" }));
  expect(plotted()).toEqual([0, 3]);
  pointAtChart();
  expect(text("pace-chart-tooltip")).toContain("3 Laps");
  await user.click(screen.getByRole("button", { name: "Laps" }));
  expect(plotted()).toEqual([8, 0]);
});

test("laps with one identical time draw every gridline without a React warning", () => {
  const consoleError = spyOn(console, "error").mockImplementation(() => {});
  openPanel(THREE_SESSIONS.map((lap) => ({ ...lap, lapTime: 90 })));
  expect(screen.getByTestId("pace-chart-y-axis").children).toHaveLength(4);
  expect(consoleError).not.toHaveBeenCalled();
});

test("without laps every panel stays, empty and labelled with its scope", () => {
  const text = openPanel([]);
  expect(text("pace-empty")).toBe("No laps recorded yet");
  expect(text("pace-best")).toContain("—");
  expect(text("pace-theoretical-total")).toBe("—");
  for (const panel of ["pace-tile-consistency", "pace-tile-left-on-table", "pace-distribution", "pace-sector-ranges", "pace-by-lap-number"]) {
    expect(text(panel)).toContain("last 100");
  }
});
