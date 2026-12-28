import { controlLabels, renderWithQueries, screen, within } from "@raceiq/test-dom";
import { expect, test } from "bun:test";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { CornerFocusProvider } from "@raceiq/client-platform/stores/corner-focus";
import type { CornerAction, TurnIdentity } from "@raceiq/lap-replay-contracts";
import type { InputsAnalysis } from "../../src/components/comparison/compare-ai-types";
import { InputsModal } from "../../src/components/comparison/compare-ai-modals";

const VERDICT = "Lap A gains at Lesmo.", ACTION = "Match the exit of Ascari.", DETAIL = "Lift later into Parabolica.";
const link = (id: string, cornerKey: string, label: string, target: CornerAction["target"], path: string, text: string): CornerAction =>
  ({ id, cornerKey, label, target, path, span: { start: text.indexOf(label), end: text.indexOf(label) + label.length } });

const analysis: InputsAnalysis = {
  verdict: VERDICT,
  segments: [{ name: "Ascari", type: "corner", throttle: "Later at T2 on lap B.", brake: "Same.", steering: "Same.", action: ACTION, severity: "major" }],
  coaching: [{ tip: "Carry more speed", detail: DETAIL, targetLap: "B" }],
  actions: [
    link("verdict", "t1", "Lesmo", "A", "verdict", VERDICT),
    link("segment", "t2", "Ascari", "linked", "segments[0].action", ACTION),
    link("tip", "t3", "Parabolica", "B", "coaching[0].detail", DETAIL),
  ],
  pair: { lapAId: 7, lapBId: 8 },
};

function openReport(loadedPair: { lapAId: number; lapBId: number }) {
  const played: string[] = [];
  const focus = (action: CornerAction, { loop }: { loop: boolean }) => { played.push(`${action.cornerKey} ${action.target}${loop ? " repeating" : ""}`); return true; };
  const turns: TurnIdentity[] = [{ key: "t2", number: 2, name: "Ascari" }];
  const view = renderWithQueries(
    <ControlLabelsProvider labels={controlLabels}><CornerFocusProvider value={{ focus, clear: () => {}, active: null, running: false, turns, target: "linked", enabled: true }}>
      <InputsModal analysis={analysis} onClose={() => {}} loadedPair={loadedPair} onJumpToFrac={() => { played.push("jump"); }}
        trackSegments={[{ name: "Lesmo", startFrac: 0.1, endFrac: 0.2 }, { name: "Ascari", startFrac: 0.6, endFrac: 0.7 }]} />
    </CornerFocusProvider></ControlLabelsProvider>,
  );
  return { ...view, played, report: within(screen.getByRole("dialog")) };
}

test("each link of a comparison report plays its corner on lap A, lap B, or both", async () => {
  const { user, played, report } = openReport({ lapAId: 7, lapBId: 8 });
  for (const name of ["Lesmo", "Parabolica", "Ascari"]) await user.click(report.getByRole("button", { name }));
  expect(played).toEqual(["t1 A", "t3 B", "t2 linked"]);
  await user.click(report.getByRole("button", { name: "T2" }));
  expect(played.at(-1)).toBe("t2 linked");
  await user.click(report.getByText("Match the exit of"));
  expect(played.at(-1)).toBe("Ascari linked");
});

test("a report about another pair of laps has no links", async () => {
  const { user, played, report } = openReport({ lapAId: 7, lapBId: 9 });
  expect(report.getByText(VERDICT)).toBeDefined();
  expect(report.getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Close"]);
  await user.click(report.getByText(ACTION));
  expect(played).toEqual([]);
});
