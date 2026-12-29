import type { Meta, StoryObj } from "@storybook/react";
import { expect, fn } from "storybook/test";
import { useState } from "react";
import { DRIVER_TRAIT_IDS, type DriverFindingId, type DriverProfileOverview, type DriverTrait, type DriverTraitFinding, type DriverTraitId } from "@raceiq/shared/racing/driver-profile/overview";
import type { DriverStoredSummary } from "../components/driver/AiSummaryCard";
import type { DriverProfileViewProps } from "../components/driver/DriverProfileView";
import { DriverProfileView } from "../components/driver/DriverProfileView";

type CountFinding = Extract<DriverTraitFinding, { kind: "count" }>;

const noop = () => undefined;
const DAY_MS = 86_400_000;
const NOW = Date.parse("2026-07-29T00:00:00.000Z");
const LAPS = 214;
const LAPS_BEFORE = 131;
const daysAgo = (days: number) => new Date(NOW - days * DAY_MS).toISOString();
const WEEK_STARTS = Array.from({ length: 26 }, (_, index) => daysAgo((26 - index) * 7));

function finding(id: DriverFindingId, affected: number, before: number | null, overrides: Partial<CountFinding> = {}): CountFinding {
  return {
    id, kind: "count", unit: "laps", affectsScore: true, judged: true,
    current: { affected, checked: LAPS },
    previous: before === null ? null : { affected: before, checked: LAPS_BEFORE },
    medianTimeLossS: null, stint: null, example: { sessionId: 212, lapId: 4821 }, ...overrides,
  };
}

const SAMPLES: Record<DriverTraitId, Pick<DriverTrait, "sampleUnit" | "minimum">> = {
  braking: { sampleUnit: "laps", minimum: { score: 10, week: 10 } },
  "trail-braking": { sampleUnit: "laps", minimum: { score: 10, week: 10 } },
  throttle: { sampleUnit: "laps", minimum: { score: 10, week: 10 } },
  consistency: { sampleUnit: "sessions", minimum: { score: 3, week: 1 } },
  "tyre-management": { sampleUnit: "laps", minimum: { score: 10, week: 10 } },
  racecraft: { sampleUnit: "races", minimum: { score: 5, week: 5 } },
};

const FINDINGS: Record<DriverTraitId, DriverTraitFinding[]> = {
  braking: [
    finding("driving-coasting", 98, 76, { medianTimeLossS: 0.18, stint: { early: { affected: 54, checked: 80 }, later: { affected: 44, checked: 134 } } }),
    finding("tire-lockup", 17, 9),
    finding("driving-late-braking-overshoot", 12, 12),
    finding("driving-downshift-over-rev", 100, 66, { affectsScore: false }),
    finding("driving-abs-activation", 190, 118, { affectsScore: false, judged: false }),
  ],
  "trail-braking": [
    { ...finding("score-trail-braking", 560, 401), unit: "braking-zones", judged: false, current: { affected: 560, checked: 1926 }, previous: { affected: 401, checked: 1179 } },
    finding("driving-early-braking", 60, 47, { affectsScore: false, judged: false }),
  ],
  throttle: [finding("tire-spin", 64, 52, { stint: { early: { affected: 32, checked: 80 }, later: { affected: 32, checked: 134 } } }), finding("driving-binary-throttle", 51, 39), finding("driving-throttle-micro-lifts", 20, 15, { medianTimeLossS: 0.07 }), finding("driving-rev-limiter", 30, 11, { affectsScore: false })],
  consistency: [
    { id: "score-consistency", kind: "spread", affectsScore: true, judged: true, currentS: 0.71, previousS: 0.74, example: { sessionId: 212, lapId: null } },
    finding("score-clean-laps", 30, 26, { affectsScore: false }),
    finding("driving-kerb-riding", 75, 52, { affectsScore: false }),
  ],
  "tyre-management": [finding("driving-understeer-scrub", 90, 39, { stint: { early: { affected: 26, checked: 80 }, later: { affected: 64, checked: 134 } } }), finding("tire-overheat", 21, 10), finding("driving-counter-steer", 14, 12, { affectsScore: false })],
  racecraft: [{ ...finding("score-racecraft", 9, 11), unit: "races", current: { affected: 9, checked: 25 }, previous: { affected: 11, checked: 28 }, example: { sessionId: 198, lapId: null } }],
};

/** Weeks 4, 10, 16 and 22 have no score. */
const scoredWeeks = (score: number): DriverTrait["weeks"] => WEEK_STARTS.map((from, index) => (index % 6 === 3 ? { from, score: null, samples: 4 } : { from, score: Math.round(score - 8 + index * 0.3 + (index % 4) * 2), samples: 13 }));
const emptyWeeks = (samples = 0): DriverTrait["weeks"] => WEEK_STARTS.map((from) => ({ from, score: null, samples }));

function trait(id: DriverTraitId, current: number, previous: number | null, overrides: Partial<DriverTrait> = {}): DriverTrait {
  return {
    id,
    ...SAMPLES[id],
    current: { score: current, samples: LAPS },
    previous: { score: previous, samples: previous === null ? 0 : LAPS_BEFORE },
    delta: previous === null ? null : current - previous,
    unavailableReason: null,
    samplesNeeded: null,
    topDetector: null,
    weeks: scoredWeeks(current),
    findings: FINDINGS[id],
    ...overrides,
  };
}

function unscored(id: DriverTraitId, reason: NonNullable<DriverTrait["unavailableReason"]>, overrides: Partial<DriverTrait> = {}): DriverTrait {
  return trait(id, 0, null, {
    current: { score: null, samples: 0 },
    unavailableReason: reason,
    samplesNeeded: reason === "not-enough-evidence" ? SAMPLES[id].minimum.score : null,
    weeks: emptyWeeks(),
    findings: [],
    ...overrides,
  });
}

const FULL_TRAITS = [trait("braking", 61, 55), trait("trail-braking", 71, 66), trait("throttle", 64, 63), trait("consistency", 77, 77), trait("tyre-management", 58, 65), trait("racecraft", 64, 61)];
const replaceTrait = (changed: DriverTrait) => FULL_TRAITS.map((item) => (item.id === changed.id ? changed : item));

const PACE: DriverProfileOverview["pace"] = {
  current: { paceLaps: LAPS, medianPacePct: 1.4, cleanRate: 0.86 },
  previous: { paceLaps: LAPS_BEFORE, medianPacePct: 2.1, cleanRate: 0.8 },
  paceDeltaPct: -0.7,
  cleanRateDelta: 0.06,
  paceDirection: "improving",
  weeks: WEEK_STARTS.map((from, index) => ({ from, paceLaps: index % 6 === 3 ? 0 : 13, medianPacePct: index % 6 === 3 ? null : 2.6 - index * 0.05 })),
};
const NO_PACE_WINDOW = { paceLaps: 0, medianPacePct: null, cleanRate: null };
const NOT_COMPARABLE = { previous: NO_PACE_WINDOW, paceDeltaPct: null, cleanRateDelta: null, paceDirection: "unavailable" } as const;

function overview(overrides: Partial<DriverProfileOverview> = {}): DriverProfileOverview {
  return {
    version: 1,
    gameId: "f1-2025",
    career: { laps: 1284, drivenSeconds: 141_300, distanceMeters: 6_410_000, distanceLaps: 1284, circuits: 18, sessions: 96, pendingSessions: 0 },
    windows: { current: { from: daysAgo(90), to: daysAgo(0) }, previous: { from: daysAgo(180), to: daysAgo(90) } },
    coverage: { eligibleLaps: 345, analysedLaps: 345, currentAnalysedLaps: LAPS },
    traits: FULL_TRAITS,
    strength: "consistency",
    next: "tyre-management",
    faults: [],
    pace: PACE,
    ...overrides,
  };
}

const NEW_DRIVER = overview({
  career: { laps: 0, drivenSeconds: 0, distanceMeters: null, distanceLaps: 0, circuits: 0, sessions: 0, pendingSessions: 0 },
  coverage: { eligibleLaps: 0, analysedLaps: 0, currentAnalysedLaps: 0 },
  traits: DRIVER_TRAIT_IDS.map((id) => unscored(id, "not-enough-evidence")),
  strength: null,
  next: null,
  pace: { ...NOT_COMPARABLE, current: NO_PACE_WINDOW, weeks: WEEK_STARTS.map((from) => ({ from, paceLaps: 0, medianPacePct: null })) },
});

const SIX_LAPS = { previous: null, current: { affected: 3, checked: 6 } };
const FEW_LAPS = overview({
  career: { laps: 6, drivenSeconds: 560, distanceMeters: 23_500, distanceLaps: 6, circuits: 1, sessions: 1, pendingSessions: 0 },
  coverage: { eligibleLaps: 6, analysedLaps: 6, currentAnalysedLaps: 6 },
  traits: DRIVER_TRAIT_IDS.map((id) => {
    const needed = SAMPLES[id].sampleUnit === "laps" ? { samplesNeeded: 4 } : {};
    return unscored(id, "not-enough-evidence", id === "braking" ? { ...needed, findings: [finding("driving-coasting", 0, null, { ...SIX_LAPS, medianTimeLossS: 0.12 }), finding("driving-downshift-over-rev", 0, null, { ...SIX_LAPS, affectsScore: false })] } : needed);
  }),
  strength: null,
  next: null,
  pace: { ...NOT_COMPARABLE, current: { paceLaps: 6, medianPacePct: 1.4, cleanRate: 0.83 }, weeks: WEEK_STARTS.map((from, index) => ({ from, paceLaps: index === 25 ? 6 : 0, medianPacePct: index === 25 ? 1.4 : null })) },
});

const NOT_ANALYSED = overview({
  coverage: { eligibleLaps: 345, analysedLaps: 4, currentAnalysedLaps: 4 },
  traits: FULL_TRAITS.map((item) => (item.id === "consistency" || item.id === "racecraft" ? item : unscored(item.id, "not-analysed"))),
  strength: "consistency",
  next: null,
});

const SUMMARY: DriverStoredSummary = {
  headline: "Your pace is becoming more repeatable",
  summary: "The recent window is faster and tighter than the previous baseline, with enough clean laps to make the direction credible.",
  advice: [],
};
const NO_SUMMARY = { plan: null, planDate: null };

function args(data: DriverProfileOverview | null, ai: Partial<DriverProfileViewProps["ai"]> = {}, chosen: DriverTraitId = data?.next ?? "braking"): DriverProfileViewProps {
  return {
    gameName: "F1 25",
    gameRoute: "/f125",
    overview: data,
    overviewFailed: false,
    onRetryOverview: noop,
    chosen: data && chosen,
    onChoose: fn(),
    onOpenLaps: noop,
    formatDistance: (meters) => `${Math.round(meters / 1000).toLocaleString("en")} km`,
    backfill: { running: false, processed: 0, failed: false, onStart: noop },
    ai: { plan: SUMMARY, grounded: true, planDate: daysAgo(1), state: "succeeded", runError: null, loadFailed: false, onRetry: noop, refreshing: false, canRefresh: true, onRefresh: fn(), ...ai },
    details: { open: false, onOpenChange: noop, fingerprint: null, failed: false, onRetry: noop, runHistory: [] },
  };
}

/** Choosing works in every story, as it does through the address in the app. */
function InteractiveView(props: DriverProfileViewProps) {
  const [chosen, setChosen] = useState(props.chosen);
  const [detailsOpen, setDetailsOpen] = useState(props.details.open);
  return (
    <DriverProfileView
      {...props}
      chosen={chosen}
      onChoose={(id) => { setChosen(id); props.onChoose(id); }}
      details={{ ...props.details, open: detailsOpen, onOpenChange: setDetailsOpen }}
    />
  );
}

const meta = {
  title: "Driver/Profile",
  component: DriverProfileView,
  parameters: { layout: "fullscreen" },
  render: (props) => <InteractiveView {...props} />,
  decorators: [(Story) => <div className="h-screen overflow-y-auto bg-app-bg [container:workspace_/_size]"><Story /></div>],
} satisfies Meta<typeof DriverProfileView>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Full: Story = {
  args: args(overview()),
  play: async ({ args: { onChoose }, canvas, userEvent }) => {
    await expect(canvas.getByRole("heading", { name: "Tyre management", level: 2 })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: /^Braking/ }));
    await expect(onChoose).toHaveBeenCalledWith("braking");
    await expect(canvas.getByRole("heading", { name: "Braking", level: 2 })).toBeVisible();
    await expect(canvas.getByRole("heading", { name: "Coasting" })).toBeVisible();
  },
};
export const FewLaps: Story = { args: args(FEW_LAPS, { ...NO_SUMMARY, state: "disabled" }) };
export const NotAnalysed: Story = { args: args(NOT_ANALYSED) };
export const NotInThisGame: Story = { args: args(overview({ traits: replaceTrait(unscored("racecraft", "unsupported-by-game")) }), {}, "racecraft") };
export const NoLaps: Story = { args: args(NEW_DRIVER, { ...NO_SUMMARY, state: "disabled", canRefresh: false }) };
export const NothingFound: Story = { args: args(overview({ traits: replaceTrait(trait("braking", 100, 100, { findings: [], weeks: WEEK_STARTS.map((from) => ({ from, score: 100, samples: 13 })) })) }), {}, "braking") };
export const NoScoredWeek: Story = { args: args(overview({ traits: replaceTrait(trait("braking", 61, 55, { weeks: emptyWeeks(6) })) }), {}, "braking") };
export const Analysing: Story = { args: { ...args(NOT_ANALYSED), backfill: { running: true, processed: 75, failed: false, onStart: noop } } };
export const AnalysingStopped: Story = { args: { ...args(NOT_ANALYSED), backfill: { running: false, processed: 75, failed: true, onStart: noop } } };
export const AiWriting: Story = { args: args(overview(), { state: "running", refreshing: true, canRefresh: false }) };
export const AiFailed: Story = { args: args(overview(), { state: "failed", runError: "The model did not answer in time." }) };
export const NoAiProvider: Story = { args: args(overview(), { ...NO_SUMMARY, state: "not-configured", reason: "No driver-profile AI provider is configured.", canRefresh: false }) };
export const OutOfDateSummary: Story = { args: args(overview(), { grounded: false }) };
export const Loading: Story = { args: args(null) };
export const LoadFailed: Story = { args: { ...args(null), overviewFailed: true } };
export const DetailsOpen: Story = { args: { ...args(overview()), details: { open: true, onOpenChange: noop, fingerprint: null, failed: true, onRetry: noop, runHistory: [] } } };
