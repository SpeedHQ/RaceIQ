import type { Meta, StoryObj } from "@storybook/react";
import type { DriverProfileOverview, DriverTrait, DriverTraitId, DriverTraitUnavailableReason } from "@raceiq/shared/racing/driver-profile/overview";
import type { DriverStoredSummary } from "../components/driver/AiSummaryCard";
import type { DriverProfileViewProps } from "../components/driver/DriverProfileView";
import { DriverProfileView } from "../components/driver/DriverProfileView";
import { Button } from "@raceiq/client-ui/button";

const noop = () => undefined;
const DAY_MS = 86_400_000;
const NOW = Date.parse("2026-07-29T00:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW - days * DAY_MS).toISOString();

function sampleUnit(id: DriverTraitId): DriverTrait["sampleUnit"] {
  if (id === "consistency") return "sessions";
  return id === "racecraft" ? "races" : "laps";
}

function traitWindow(score: number | null, samples: number) {
  return { score, samples: score === null ? 0 : samples };
}

function traitDelta(current: number | null, previous: number | null): number | null {
  return current === null || previous === null ? null : current - previous;
}

function topDetector(id: string | null): DriverTrait["topDetector"] {
  return id ? { id, label: id, lapsAffected: 61, lapsChecked: 214 } : null;
}

function trait(id: DriverTraitId, current: number | null, previous: number | null, reason: DriverTraitUnavailableReason | null = null, detector: string | null = null): DriverTrait {
  return {
    id,
    sampleUnit: sampleUnit(id),
    current: traitWindow(current, 214),
    previous: traitWindow(previous, 131),
    delta: traitDelta(current, previous),
    unavailableReason: current === null ? (reason ?? "not-enough-evidence") : null,
    topDetector: topDetector(detector),
  };
}

const FULL_TRAITS = [
  trait("braking", 82, 76, null, "driving-coasting"),
  trait("trail-braking", 47, 52),
  trait("throttle", 71, 70),
  trait("consistency", 77, 77),
  trait("tyre-management", 58, 57, null, "driving-understeer-scrub"),
  trait("racecraft", 64, 70),
];

function overview(overrides: Partial<DriverProfileOverview> = {}): DriverProfileOverview {
  return {
    version: 1,
    gameId: "f1-2025",
    career: { laps: 1284, drivenSeconds: 141_300, distanceMeters: 6_410_000, distanceLaps: 1284, circuits: 18, sessions: 96, pendingSessions: 0 },
    windows: { current: { from: daysAgo(90), to: daysAgo(0) }, previous: { from: daysAgo(180), to: daysAgo(90) } },
    coverage: { eligibleLaps: 214, analysedLaps: 214, currentAnalysedLaps: 214 },
    traits: FULL_TRAITS,
    strength: "braking",
    next: "tyre-management",
    faults: [
      { id: "driving-late-braking-overshoot", trait: "braking", lapsAffected: 22, lapsChecked: 214, medianTimeLossS: 0.31 },
      { id: "driving-understeer-scrub", trait: "tyre-management", lapsAffected: 61, lapsChecked: 214, medianTimeLossS: null },
      { id: "tire-lockup-FL", trait: "braking", lapsAffected: 17, lapsChecked: 214, medianTimeLossS: null },
    ],
    pace: {
      current: { paceLaps: 214, medianPacePct: 1.4, cleanRate: 0.86 },
      previous: { paceLaps: 131, medianPacePct: 2.1, cleanRate: 0.8 },
      paceDeltaPct: -0.7,
      cleanRateDelta: 0.06,
      paceDirection: "improving",
      weeks: Array.from({ length: 26 }, (_, index) => ({ from: daysAgo((26 - index) * 7), paceLaps: index % 6 === 3 ? 0 : 13, medianPacePct: index % 6 === 3 ? null : 2.6 - index * 0.05 })),
    },
    ...overrides,
  };
}

const NEW_DRIVER = overview({
  career: { laps: 0, drivenSeconds: 0, distanceMeters: null, distanceLaps: 0, circuits: 0, sessions: 0, pendingSessions: 0 },
  coverage: { eligibleLaps: 0, analysedLaps: 0, currentAnalysedLaps: 0 },
  traits: FULL_TRAITS.map(({ id }) => trait(id, null, null)),
  strength: null,
  next: null,
  faults: [],
  pace: { current: { paceLaps: 0, medianPacePct: null, cleanRate: null }, previous: { paceLaps: 0, medianPacePct: null, cleanRate: null }, paceDeltaPct: null, cleanRateDelta: null, paceDirection: "unavailable", weeks: [] },
});

const SUMMARY: DriverStoredSummary = {
  headline: "Your pace is becoming more repeatable",
  summary: "The recent window is faster and tighter than the previous baseline, with enough clean laps to make the direction credible.",
  advice: [{ faultId: "driving-late-braking-overshoot", action: "Brake a little earlier and release the pedal smoothly into the corner." }],
};

function args(data: DriverProfileOverview, ai: Partial<DriverProfileViewProps["ai"]> = {}): DriverProfileViewProps {
  return {
    overview: data,
    overviewFailed: false,
    onRetryOverview: noop,
    formatDistance: (meters) => `${Math.round(meters / 1000).toLocaleString("en")} km`,
    backfill: { running: false, processed: 0, failed: false, onStart: noop },
    ai: { plan: SUMMARY, grounded: true, planDate: daysAgo(1), state: "succeeded", runError: null, loadFailed: false, onRetry: noop, ...ai },
    details: { open: false, onOpenChange: noop, fingerprint: null, failed: false, onRetry: noop, runHistory: [] },
  };
}

const meta = {
  title: "Driver/Profile",
  component: DriverProfileView,
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="@container/workspace mx-auto max-w-6xl px-4 py-6">
        <header className="mb-5 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold text-app-text">Driver Profile</h1>
            <p className="text-sm text-app-text-muted">How your driving is changing</p>
          </div>
          <div className="flex gap-2">
            <Button type="button">All F1 25 laps</Button>
            <Button type="button">Refresh AI summary</Button>
          </div>
        </header>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DriverProfileView>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Full: Story = { args: args(overview()) };
export const OutOfDateSummary: Story = { args: args(overview(), { plan: { ...SUMMARY, advice: [] }, grounded: false }) };
export const NewDriver: Story = { args: args(NEW_DRIVER, { plan: null, planDate: null, state: "disabled" }) };
export const UnsupportedTrait: Story = {
  args: args(overview({ traits: [...FULL_TRAITS.slice(0, 5), trait("racecraft", null, null, "unsupported-by-game")] })),
};
export const PartlyAnalysed: Story = {
  args: args(
    overview({
      coverage: { eligibleLaps: 246, analysedLaps: 4, currentAnalysedLaps: 4 },
      traits: FULL_TRAITS.map(({ id }) => (id === "consistency" || id === "racecraft" ? trait(id, 71, null) : trait(id, null, null, "not-analysed"))),
      strength: null,
      next: null,
      faults: [],
    }),
  ),
};
export const TwoTraits: Story = {
  args: args(overview({ traits: FULL_TRAITS.map((item) => (item.id === "braking" || item.id === "throttle" ? item : trait(item.id, null, null))), strength: "braking", next: "throttle" })),
};
export const NoAiProvider: Story = { args: args(overview(), { plan: null, planDate: null, state: "not-configured", reason: "No AI provider is configured." }) };
