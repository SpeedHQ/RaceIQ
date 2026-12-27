import { renderWithQueries, screen, within } from "@raceiq/test-dom";
import { expect, test } from "bun:test";
import { CornerFocusProvider } from "@raceiq/client-platform/stores/corner-focus";
import type { CornerAction } from "@raceiq/lap-replay-contracts";
import type { ReactElement } from "react";
import { AnalysisDisplay } from "../../ui/ai/analysis-display";
import type { AnalysisData } from "../../ui/ai/analysis-types";
import { CornerActionMarkdown } from "../../ui/ai-chat/CornerActionMarkdown";

const SEGMENTS = [
  { name: "Lesmo", number: 1, type: "corner", startFrac: 0.1, endFrac: 0.2 },
  { name: "Ascari", number: 2, type: "corner", startFrac: 0.6, endFrac: 0.7 },
] as const;

const analysis = {
  lapId: 7,
  verdict: "Brake later at Lesmo.",
  pace: [], handling: [],
  corners: [{ name: "Ascari", severity: "major", issue: "The line runs wide.", fix: "Turn in later." }],
  braking: [], throttle: [], coaching: [],
  actions: [
    { id: "lesmo", cornerKey: "t1", label: "Lesmo", target: "solo", path: "verdict", span: { start: 15, end: 20 } },
    { id: "lost", cornerKey: "t9", label: "Parabolica", target: "solo", path: "verdict", span: { start: 0, end: 5 } },
  ],
} as unknown as AnalysisData;

function open(ui: ReactElement) {
  const focused: { corner: string; loop: boolean }[] = [];
  const focus = (action: CornerAction, { loop }: { loop: boolean }) => { focused.push({ corner: action.cornerKey, loop }); return true; };
  const view = renderWithQueries(
    <CornerFocusProvider value={{ focus, clear: () => {}, active: null, running: false, turns: [], target: "solo", enabled: true }}>{ui}</CornerFocusProvider>,
  );
  return { ...view, focused };
}
const openAnalysis = (lapId: number) => open(<AnalysisDisplay analysis={analysis} segments={[...SEGMENTS] as never} lapId={lapId} onJumpToFrac={() => {}} />);

test("a corner named in an analysis is a link, a corner it does not name is not: a click plays it once, Shift repeats it", async () => {
  const { user, focused } = openAnalysis(7);
  const link = screen.getByRole("button", { name: "Lesmo" });
  expect(screen.queryByRole("button", { name: "Parabolica" })).toBeNull();
  await user.click(link);
  await user.keyboard("{Shift>}");
  await user.click(link);
  await user.keyboard("{/Shift}");
  expect(focused).toEqual([{ corner: "t1", loop: false }, { corner: "t1", loop: true }]);
});

test("the keyboard opens an analysis link: Enter once, Shift+Space repeating", async () => {
  const { user, focused } = openAnalysis(7);
  screen.getByRole("button", { name: "Lesmo" }).focus();
  await user.keyboard("{Enter}");
  await user.keyboard("{Shift>} {/Shift}");
  expect(focused).toEqual([{ corner: "t1", loop: false }, { corner: "t1", loop: true }]);
});

test("the card of a problem corner plays that corner", async () => {
  const { user, focused } = openAnalysis(7);
  await user.click(screen.getByText("The line runs wide."));
  expect(focused).toEqual([{ corner: "t2", loop: false }]);
});

test("the analysis of another lap has no links and no playable cards", async () => {
  const { user, focused, container } = openAnalysis(8);
  expect(screen.getByText("Brake later at Lesmo.")).toBeDefined();
  expect(within(container).queryAllByRole("button")).toEqual([]);
  await user.click(screen.getByText("The line runs wide."));
  expect(focused).toEqual([]);
});

test("a corner named in a chat answer is a link with the same keys", async () => {
  const action = { id: "a1", cornerKey: "t2", label: "Ascari", target: "solo", span: { start: 8, end: 14 } } as CornerAction;
  const { user, focused } = open(<CornerActionMarkdown text="Lift at Ascari early" actions={[action]} />);
  const link = screen.getByRole("button", { name: "Ascari" });
  await user.click(link);
  await user.keyboard("{Shift>} {/Shift}");
  expect(focused).toEqual([{ corner: "t2", loop: false }, { corner: "t2", loop: true }]);
});
