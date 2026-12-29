import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import type { DriverCornerAnalysis, DriverCornerBuildStatus, DriverTurn } from "@raceiq/shared/racing/driver-profile/corners";
import type { DriverProfileOverview, DriverTrait, DriverTraitId, DriverTraitUnavailableReason } from "@raceiq/shared/racing/driver-profile/overview";
import type { DriverStoredSummary } from "../components/driver/AiSummaryCard";
import type { CornerRepeatabilityState } from "../components/driver/corner-repeatability";
import type { DriverProfileViewProps } from "../components/driver/DriverProfileView";
import { DriverProfileView } from "../components/driver/DriverProfileView";
import { Button } from "@raceiq/client-ui/button";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);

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

const TURNS: DriverTurn[] = [
  {
    carId: "1", carName: "Ferrari SF-25", trackId: "5", trackName: "Monaco", cornerIndex: 5, cornerLabel: "Grand Hotel Hairpin", passes: 18, sessions: 4,
    timeSpreadS: { current: 0.41, previous: 0.52 }, minSpeedMps: { current: 13.1, previous: 12.6 }, minSpeedSpreadMps: { current: 1.4, previous: 1.9 },
    brakeReleaseSpreadM: { current: 6.5, previous: 8.1 }, throttlePickupSpreadM: { current: 9.2, previous: 9.9 }, minSpeedTrendMpsPer30d: 0.3,
  },
  {
    carId: "4", carName: "McLaren MCL39", trackId: "10", trackName: "Autodromo Internazionale del Mugello", cornerIndex: 7, cornerLabel: "Arrabbiata 1", passes: 11, sessions: 2,
    timeSpreadS: { current: 0.18, previous: null }, minSpeedMps: { current: 68.2, previous: null }, minSpeedSpreadMps: { current: 2.2, previous: null },
    brakeReleaseSpreadM: { current: null, previous: null }, throttlePickupSpreadM: { current: 14.8, previous: null }, minSpeedTrendMpsPer30d: null,
  },
];

function cornerAnalysis(turns: DriverTurn[], measuredLaps = 40): DriverCornerAnalysis {
  const measured = turns.length > 0;
  return {
    version: 1,
    gameId: "f1-2025",
    windows: { current: { from: daysAgo(90), to: daysAgo(0) }, previous: { from: daysAgo(180), to: daysAgo(90) } },
    coverage: { eligibleLaps: 42, measuredLaps },
    summary: {
      turnsMeasured: turns.length,
      timeSpreadS: measured ? { current: 0.14, previous: 0.19 } : { current: null, previous: null },
      throttleRampS: measured ? { current: 0.62, previous: 0.55 } : { current: null, previous: null },
      steeringSpreadPerS: measured ? { current: 0.08, previous: null } : { current: null, previous: null },
    },
    turns,
  };
}

function corners(status: Partial<DriverCornerBuildStatus>, analysis = cornerAnalysis(TURNS)): CornerRepeatabilityState {
  return {
    status: { state: "idle", eligibleSessions: 12, builtSessions: 12, run: { done: 0, total: 0, failed: 0 }, ...status },
    analysis, unavailable: false, recording: false, starting: false, loadFailed: false, onStart: noop, onRetry: noop,
  };
}

function args(data: DriverProfileOverview, ai: Partial<DriverProfileViewProps["ai"]> = {}): DriverProfileViewProps {
  return {
    overview: data,
    overviewFailed: false,
    onRetryOverview: noop,
    formatDistance: (meters) => `${Math.round(meters / 1000).toLocaleString("en")} km`,
    backfill: { running: false, processed: 0, failed: false, onStart: noop },
    ai: { plan: SUMMARY, grounded: true, planDate: daysAgo(1), state: "succeeded", runError: null, loadFailed: false, onRetry: noop, ...ai },
    details: { open: false, onOpenChange: noop, fingerprint: null, failed: false, onRetry: noop, corners: corners({}), runHistory: [] },
  };
}

function cornerArgs(state: CornerRepeatabilityState): DriverProfileViewProps {
  const base = args(overview());
  return { ...base, details: { ...base.details, open: true, corners: state } };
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
        <QueryClientProvider client={queryClient}>
          <Story />
        </QueryClientProvider>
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
export const CornersReady: Story = { args: cornerArgs(corners({})) };
export const CornersNotBuilt: Story = { args: cornerArgs(corners({ builtSessions: 0 }, cornerAnalysis([], 0))) };
export const CornersBuilding: Story = { args: cornerArgs(corners({ state: "building", builtSessions: 8, run: { done: 3, total: 7, failed: 0 } })) };
export const CornersPaused: Story = { args: cornerArgs(corners({ state: "paused", builtSessions: 5, run: { done: 5, total: 12, failed: 0 } })) };
export const CornersFailed: Story = { args: cornerArgs(corners({ state: "failed", builtSessions: 10, run: { done: 12, total: 12, failed: 2 } })) };
export const CornersUnavailable: Story = { args: cornerArgs(corners({ state: "unavailable", builtSessions: 0 }, cornerAnalysis([], 0))) };
export const CornersTooFewLaps: Story = { args: cornerArgs(corners({}, cornerAnalysis([]))) };
export const CornersNoTrackData: Story = { args: cornerArgs(corners({}, cornerAnalysis([], 0))) };
