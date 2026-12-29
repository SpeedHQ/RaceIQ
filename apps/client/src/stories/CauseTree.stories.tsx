import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, fn } from "storybook/test";
import type { SymptomCause } from "@raceiq/shared/racing/tuning/causes";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import { CauseTree, IssuesView } from "@raceiq/session-analyse/ui";
import { fakeDrivingTree, fakeInconclusiveTree, fakeLapCauses, fakeRankedTree } from "./setupEngineerFakeLap";

const [ranked, contradicted] = fakeRankedTree.causes as [SymptomCause, SymptomCause];

const meta = {
  component: CauseTree,
  args: {
    tree: fakeRankedTree,
    units: { speed: (metresPerSecond) => metresPerSecond * 3.6, speedLabel: "km/h", temp: (celsius) => celsius, tempLabel: "°C" },
    onPreviewChange: fn(),
  },
  decorators: [(Story) => <div className="max-w-xl p-4"><Story /></div>],
} satisfies Meta<typeof CauseTree>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Ranked: Story = {
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Preview with Setup Engineer" }));
    await expect(args.onPreviewChange).toHaveBeenCalledWith({ component: "Rear Wing", direction: "decrease", magnitude: "small", cause: "Aero balance too far rearward", place: "T9" });
  },
};

export const Inconclusive: Story = { args: { tree: fakeInconclusiveTree } };

export const DrivingCauseWithUnavailableCauses: Story = { args: { tree: fakeDrivingTree } };

export const EngineProposesNothing: Story = {
  args: {
    tree: {
      ...fakeRankedTree,
      causes: [{ ...ranked, change: { component: "Rear Wing", direction: "decrease", intent: null, noIntentReason: "opposite-direction", sideEffects: ["less-high-speed-stability"] } } as SymptomCause, contradicted],
    },
  },
};

export const GameWithoutTuneRules: Story = {
  args: {
    tree: {
      ...fakeRankedTree,
      causes: fakeRankedTree.causes.map((cause) => ({ ...cause, change: { component: null, direction: null, intent: null, noIntentReason: "game-not-supported", sideEffects: [] } }) as SymptomCause),
    },
  },
};

export const LongLabelsInANarrowColumn: Story = {
  args: {
    tree: {
      ...fakeInconclusiveTree,
      causes: [
        { id: "hybrid-rear-regen", category: "hybrid", score: 0, evidence: [{ id: "regen-power", finding: "high", effect: "supports", values: [{ value: 118, unit: "kw", reference: 50 }] }], change: { component: null, direction: null, intent: null, noIntentReason: "game-not-supported", sideEffects: [] } },
        { id: "diff-preload-high", category: "mechanical", score: 0, evidence: [{ id: "throttle-onset", finding: "high", effect: "supports", values: [{ value: 0.62, unit: "fraction", reference: 0.3 }] }], change: { component: "Diff Preload", direction: "decrease", intent: { magnitude: "medium", scope: "lap" }, noIntentReason: null, sideEffects: ["more-exit-oversteer"] } },
      ],
    },
  },
  decorators: [(Story) => <div className="w-64"><Story /></div>],
};

const LAP_ID = 12;
const issuesClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
issuesClient.setQueryData(["lap-causes", LAP_ID], fakeLapCauses);
const cornerIssues: TuneIssue[] = [
  { kind: "understeer", severity: "warn", corner: "T9", distanceFrac: 0.61, detail: "Understeer on mid (Δ0.041 rad)", symptomId: "c9:mid:understeer" },
  { kind: "oversteer", severity: "critical", corner: "T9", distanceFrac: 0.61, detail: "Oversteer on exit (Δ0.080 rad)", symptomId: "c7:exit:oversteer" },
];

export const TwoIssuesInOneCorner: Story = {
  render: ({ onPreviewChange }) => (
    <QueryClientProvider client={issuesClient}>
      <IssuesView detail={{ gameId: "acc", lapId: LAP_ID, issues: cornerIssues, sectorCount: 3, sectorTimes: null, telemetry: [] }} onPreviewChange={onPreviewChange} />
    </QueryClientProvider>
  ),
  decorators: [(Story) => <div className="@container/workspace w-full"><Story /></div>],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Possible causes: Understeer on mid (Δ0.041 rad)" }));
    await expect(await canvas.findByText("Aero balance too far rearward")).toBeVisible();
    await expect(canvas.queryByText("Throttle applied too quickly")).toBeNull();
  },
};
