import { controlLabels, renderWithQueries, screen } from "@raceiq/test-dom";
import { expect, mock, test } from "bun:test";
import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import { FindingsCard } from "../../ui/review/track-focus/FindingsCard";

const ISSUES: TuneIssue[] = [
  { kind: "oversteer", severity: "warn", corner: "T4", distanceFrac: 0.5, detail: "Rear steps out" },
  { kind: "tyre-pressure", severity: "info", detail: "Rear pressure is low" },
];
const INSIGHTS: LapInsight[] = [
  { id: "late", category: "driving", severity: "warning", label: "Late braking", detail: "Braked 12 m late into T4", frameIndices: [40], occurrencePackets: [40] },
];

function openCard({ issues = ISSUES, insights = INSIGHTS } = {}) {
  const onIssueClick = mock((_distanceFrac: number) => {});
  const { user } = renderWithQueries(
    <ControlLabelsProvider labels={controlLabels}>
      <FindingsCard issues={issues} insights={insights} onIssueClick={onIssueClick} onIssueHover={() => {}} className="" />
    </ControlLabelsProvider>,
  );
  return { user, onIssueClick };
}

test("the findings card switches between the issues and what the detectors found", async () => {
  const { user } = openCard();
  expect(screen.getByText("Rear steps out")).toBeDefined();
  expect(screen.queryByText("Late braking")).toBeNull();

  await user.click(screen.getByRole("button", { name: /^Detector findings/ }));
  expect(screen.getByText("Late braking")).toBeDefined();
  expect(screen.getByText("Braked 12 m late into T4")).toBeDefined();
  expect(screen.queryByText("Rear steps out")).toBeNull();

  await user.click(screen.getByRole("button", { name: /^Issues/ }));
  expect(screen.getByText("Rear steps out")).toBeDefined();
});

test("only an issue with a place on track leads to that place", async () => {
  const { user, onIssueClick } = openCard();
  await user.click(screen.getByRole("button", { name: /Rear steps out/ }));
  expect(onIssueClick).toHaveBeenCalledWith(0.5);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /Rear pressure is low/ }).disabled).toBe(true);
});

test("a lap without findings says so in both lists", async () => {
  const { user } = openCard({ issues: [], insights: [] });
  expect(screen.getByText("No handling or tyre issues detected on this lap.")).toBeDefined();
  await user.click(screen.getByRole("button", { name: /^Detector findings/ }));
  expect(screen.getByText("No findings")).toBeDefined();
});
