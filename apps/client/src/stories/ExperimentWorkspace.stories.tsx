import type { Meta, StoryObj } from "@storybook/react";
import { expect } from "storybook/test";
import { dehydrate, hydrate, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { ExperimentWorkspace } from "@raceiq/setups/ui";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import type { ExperimentVersionSummary } from "@raceiq/shared/racing/experiments/summary";
import type { Experiment, ExperimentLapMetric, ExperimentVersion } from "@raceiq/setups/contracts";
import { ResponsiveWorkspace } from "@/components/ResponsiveWorkspace";
import { AnalyseTrackPanel } from "@/components/analyse/AnalyseTrackPanel";
import { fakeSessionLaps } from "@raceiq/overlays/sample-telemetry";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});

const sessionId = 42;

const fakeSession: Experiment = {
  id: sessionId,
  gameId: "acc",
  seq: 7,
  name: "Spa qualifying setup",
  carId: null,
  trackId: null,
  carName: "Huracan GT3",
  trackName: "Spa-Francorchamps",
  headVersionId: 101,
  createdAt: new Date().toISOString(),
} as Experiment;

const fakeTests: ExperimentVersion[] = [
  {
    id: 100,
    experimentId: sessionId,
    version: 1,
    label: "Base setup",
    setupPath: "C:/setups/race_dry.json",
    parentVersionId: null,
    appliedChanges: null,
    driverComment: null,
    engine: null,
    status: "active",
    createdAt: new Date(Date.now() - 3600_000).toISOString(),
    lapCount: 3,
    bestLapMs: 132450,
  },
  {
    id: 101,
    experimentId: sessionId,
    version: 2,
    label: "+1 rear wing, softer rear ARB",
    setupPath: null,
    parentVersionId: 100,
    appliedChanges: JSON.stringify([{ kind: "setup", component: "Rear wing", paths: ["aero.rearWing"], from: 4, to: 5, reason: "More rear grip in fast corners" }]),
    driverComment: "Less snap on corner exit",
    engine: "llm",
    status: "active",
    createdAt: new Date(Date.now() - 1_700_000).toISOString(),
    lapCount: 16,
    bestLapMs: 94200,
  },
];

// Extra laps against version 2 (test 101, created 10min ago) — a realistic
// stint order, not a bare enum dump: leave pit (outlap) → clean run → box
// (inlap → pit lap) → back out → one more clean lap → then a handful of
// telemetry anomalies, each tagged with its source. Covers every
// invalidReason value the pipeline produces.
const statusExampleLapsBase = [
  { id: 201, lapNumber: 11, invalidReason: "outlap" }, // kunos/lap-rules.ts: left pit, ended on track
  { id: 202, lapNumber: 12, invalidReason: null },
  { id: 203, lapNumber: 13, invalidReason: null },
  { id: 204, lapNumber: 14, invalidReason: null },
  { id: 205, lapNumber: 15, invalidReason: "inlap" }, // kunos/lap-rules.ts: started on track, boxed
  { id: 206, lapNumber: 16, invalidReason: "pit lap" }, // kunos/lap-rules.ts: both ends in pit
  { id: 207, lapNumber: 17, invalidReason: "outlap" }, // back out after the stop
  { id: 208, lapNumber: 18, invalidReason: null },
  { id: 209, lapNumber: 19, invalidReason: "telemetry lap time mismatch" }, // lap-quality.ts
  { id: 210, lapNumber: 20, invalidReason: "too few telemetry packets" }, // lap-quality.ts
  { id: 211, lapNumber: 21, invalidReason: "telemetry distance too short" }, // lap-quality.ts
  { id: 212, lapNumber: 22, invalidReason: "start/end positions too far apart" }, // lap-quality.ts
  { id: 213, lapNumber: 1, invalidReason: "starting lap" }, // lap-quality.ts: first lap of session, no valid start line crossing
  { id: 214, lapNumber: 23, invalidReason: "rewind" }, // packages/backend-core/lap-detection/detector.ts: mid-lap timestamp rewind
  { id: 215, lapNumber: 24, invalidReason: "incomplete" }, // packages/backend-core/lap-detection/detector.ts: session ended mid-lap
  { id: 216, lapNumber: 25, invalidReason: "lap skip (25 → 27)" }, // packages/backend-core/lap-detection/boundaries.ts: dropped packets, lap counter jumped
];
const statusLapCount = statusExampleLapsBase.length;
const statusExampleLaps = statusExampleLapsBase.map((l, i) => ({
  ...l,
  sessionId: 1,
  experimentId: sessionId,
  isValid: l.invalidReason === null,
  lapTime: 94.2 + i * 0.3,
  createdAt: new Date(Date.now() - (statusLapCount - i) * 95_000).toISOString(),
  carId: "42",
  trackId: "7",
  sectorTimes: [30.1, 33.5, 30.6],
  experimentVersionId: 101,
  experimentOuting: i < 6 ? 1 : 2,
}));

const sessionLaps = [...fakeSessionLaps.map((l) => ({ ...l, experimentId: sessionId })), ...statusExampleLaps];

// Server-derived per-lap metrics for every lap in the pool (not just laps 1-10):
// fuel drifts run-to-run and tyre wear climbs across the stint, so the workspace
// figures and the lap table of a version show
// realistic example data instead of "—". Wear is the worst-tyre % worn at lap end.
const fakeLapMetrics: ExperimentLapMetric[] = sessionLaps.map((l, i) => ({
  lapId: l.id,
  fuelPerLap: +(2.7 + Math.sin(i / 3) * 0.25).toFixed(2),
  tyreWear: +(3 + i * 1.4).toFixed(1),
}));

queryClient.setQueryData(["experiment", sessionId], fakeSession);
queryClient.setQueryData(["experiment-tests", sessionId], fakeTests);
queryClient.setQueryData(["experiment-lap-metrics", sessionId], fakeLapMetrics);
queryClient.setQueryData(["laps", null], sessionLaps);
queryClient.setQueryData(["laps", "acc"], sessionLaps);
queryClient.setQueryData(["settings"], { ...DEFAULT_DISPLAY_SETTINGS, chatProvider: "", chatModel: "", geminiApiKeySet: false, openaiApiKeySet: false, openaiCompatibleApiKeySet: false });
queryClient.setQueryData(["experiment-focus-history", sessionId], []);
queryClient.setQueryData(["chat-generations", "tune-session-42"], { generations: [], activeThreadId: "tune-session-42" });
queryClient.setQueryData(["experiment-chat-history", sessionId, 1], []);
queryClient.setQueryData(["chat-run-status", "tune-session-42"], null);

/** Seeds another experiment. The data counts as fresh for a day, so the story shows it without a server. */
function seedExperiment(id: number, experiment: Partial<Experiment> | null, tests: ExperimentVersion[] = []) {
  const fresh = { updatedAt: Date.now() + 86_400_000 };
  queryClient.setQueryData(["experiment", id], experiment && { ...fakeSession, ...experiment, id }, fresh);
  queryClient.setQueryData(["experiment-tests", id], tests, fresh);
  queryClient.setQueryData(["experiment-lap-metrics", id], [], fresh);
  queryClient.setQueryData(["experiment-focus-history", id], [], fresh);
  queryClient.setQueryData(["experiment-setup-candidates", id], [], fresh);
  queryClient.setQueryData(["chat-generations", `tune-session-${id}`], { generations: [], activeThreadId: `tune-session-${id}` }, fresh);
  queryClient.setQueryData(["experiment-chat-history", id, 1], [], fresh);
  queryClient.setQueryData(["chat-run-status", `tune-session-${id}`], null, fresh);
}

const noBase = { headVersionId: null, baseSetupPath: null };
seedExperiment(43, null);
seedExperiment(44, { ...noBase, name: "First setup", focus: "car" });
seedExperiment(45, { ...noBase, name: "Smoother inputs", focus: "driver" });
seedExperiment(46, { name: "Race pace", focus: "car", lapTarget: 5 }, fakeTests.map((test) => ({ ...test, experimentId: 46 })));
queryClient.setQueryData(["acc-cars"], []);

const summary = (versionId: number, step: number): ExperimentVersionSummary => {
  const corner = (offset: number) => ({ wearPerLap: 2.4 - step * 0.3 + offset / 10, coreTempC: 84 + offset - step, pressurePsi: 27.1 + offset / 10, peakBrakeTempC: 540 - offset * 40 });
  return {
    versionId,
    lapIds: sessionLaps.filter((lap) => lap.isValid).map((lap) => lap.id),
    bestLapSec: 94.2,
    averageLapSec: 95.1 - step * 0.3,
    sectorAveragesSec: [30.4 - step * 0.1, 33.9 - step * 0.2, 30.8],
    fuelPerLap: 2.71 - step * 0.06,
    topSpeedMps: 71.4 + step * 0.3,
    corners: { FL: corner(1), FR: corner(2), RL: corner(3), RR: corner(4) },
  };
};
queryClient.setQueryData(["experiment-lap-metrics", sessionId, "summary", 100], summary(100, 0));
queryClient.setQueryData(["experiment-lap-metrics", sessionId, "summary", 101], summary(101, 1));
queryClient.setQueryData(["experiment-run"], null);

const recording: ExperimentRunView = {
  id: 7, revision: 1, experimentId: sessionId, experimentName: fakeSession.name, gameId: "acc",
  version: { id: 101, label: "+1 rear wing, softer rear ARB", kind: "setup", setupFileName: "race_dry_v2.json", bestLapSec: 94.2 },
  comparedVersion: { id: 100, label: "Base setup", bestLapSec: 94.9 },
  state: "recording", pauseReason: null, endReason: null, targetLaps: 5, cleanLaps: 3, outing: 2, inPits: false,
  outings: [{ number: 1, cleanLaps: 2, lapCount: 3, bestLapSec: 94.5 }, { number: 2, cleanLaps: 1, lapCount: 2, bestLapSec: 94.2 }],
  unassignedLapIds: [], lastLap: { id: 208, lapTimeSec: 95.4, counted: true, reason: null }, changes: [{ label: "Rear wing", from: "4", to: "5" }],
  verdict: null, verdictDeltaSec: null, startedAt: new Date(Date.now() - 3600_000).toISOString(), endedAt: null,
};

/** The page with this test as the latest one. */
function withRun(run: Partial<ExperimentRunView> | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  hydrate(client, dehydrate(queryClient));
  client.setQueryData(["experiment-run"], run && { ...recording, ...run });
  return (Story: React.ComponentType) => {
    const Page = () => (
      <QueryClientProvider client={client}>
        <div style={{ height: "100vh", background: "var(--app-bg)" }}>
          <ResponsiveWorkspace><Story /></ResponsiveWorkspace>
        </div>
      </QueryClientProvider>
    );
    const router = createRouter({ routeTree: createRootRoute({ component: Page }), history: createMemoryHistory({ initialEntries: [`/acc/experiments/${sessionId}`] }) });
    return <RouterProvider router={router} />;
  };
}

const meta: Meta<typeof ExperimentWorkspace> = {
  title: "Dashboards/Experiments/Workspace",
  component: ExperimentWorkspace,
  parameters: { layout: "fullscreen" },
};

export default meta;
type Story = StoryObj<typeof ExperimentWorkspace>;
export const Default: Story = {
  args: { TrackPanel: AnalyseTrackPanel, gameId: "acc", experimentId: sessionId },
  decorators: [withRun(null)],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /^Base setup/ }));
    await expect(canvas.getByRole("region", { name: "Base setup" })).toBeVisible();
  },
};

export const NotFound: Story = {
  args: { TrackPanel: AnalyseTrackPanel, gameId: "acc", experimentId: 43 },
  decorators: [withRun(null)],
};

/** A setup experiment without a base starts with the checklist. */
export const WithoutBase: Story = {
  args: { TrackPanel: AnalyseTrackPanel, gameId: "acc", experimentId: 44 },
  decorators: [withRun(null)],
};

/** Driver coaching works without a setup, so the version page stays. */
export const DriverFocus: Story = {
  args: { TrackPanel: AnalyseTrackPanel, gameId: "acc", experimentId: 45 },
  decorators: [withRun(null)],
};

/** LMU has no tests, so its live screen counts the stint. */
export const LiveDashboard: Story = {
  args: { TrackPanel: AnalyseTrackPanel, gameId: "lmu", experimentId: 46 },
  decorators: [withRun(null)],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Dashboard" }));
    await expect(await canvas.findByText("0 of 5 clean laps")).toBeVisible();
  },
};

export const TestLoadSetup: Story = {
  args: { TrackPanel: AnalyseTrackPanel, gameId: "acc", experimentId: sessionId },
  decorators: [withRun({ state: "waiting-setup", cleanLaps: 0, outing: 1, outings: [], lastLap: null })],
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("button", { name: "I've loaded it" })).toBeEnabled();
  },
};

export const TestRecording: Story = {
  args: { TrackPanel: AnalyseTrackPanel, gameId: "acc", experimentId: sessionId },
  decorators: [withRun({})],
};

export const TestInPits: Story = {
  args: { TrackPanel: AnalyseTrackPanel, gameId: "acc", experimentId: sessionId },
  decorators: [withRun({ inPits: true })],
};

/** Laps past the target keep counting until the driver finishes the test. */
export const TestTargetReached: Story = {
  args: { TrackPanel: AnalyseTrackPanel, gameId: "acc", experimentId: sessionId },
  decorators: [withRun({ cleanLaps: 6 })],
};

export const TestPaused: Story = {
  args: { TrackPanel: AnalyseTrackPanel, gameId: "acc", experimentId: sessionId },
  decorators: [withRun({ state: "paused", pauseReason: "game-disconnected" })],
};

export const TestEnded: Story = {
  args: { TrackPanel: AnalyseTrackPanel, gameId: "acc", experimentId: sessionId },
  decorators: [withRun({ state: "ended", endReason: "driver", cleanLaps: 6, verdict: "faster", verdictDeltaSec: -0.312, endedAt: new Date().toISOString() })],
};
