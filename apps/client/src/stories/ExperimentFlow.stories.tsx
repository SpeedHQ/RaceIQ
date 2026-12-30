import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from "@tanstack/react-router";
import { expect, fireEvent, userEvent, within } from "storybook/test";
import { ExperimentList, ExperimentWorkspace, TestReviewPage } from "@raceiq/setups/ui";
import type { Experiment, ExperimentArmComparison, ExperimentLapMetric, ExperimentVersion } from "@raceiq/setups/contracts";
import type { ExperimentVersionSummary } from "@raceiq/shared/racing/experiments/summary";
import { AnalyseTrackPanel } from "@/components/analyse/AnalyseTrackPanel";
import { ResponsiveWorkspace } from "@/components/ResponsiveWorkspace";
import type { SemanticLapTelemetry } from "@raceiq/lap-replay-contracts"
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { GameStoryScope } from "./GameStoryScope";
import { validateTuneReviewSearch } from "@raceiq/client-platform/routes/game-routes";

/**
 * The experiment flow end to end — list → workspace → review — in both
 * variants: a CAR-focus experiment (arms are setup versions) and a DRIVER-focus
 * experiment (arms are drills, no setup file).
 *
 * These stories now describe shipped behaviour rather than a spec. Focus
 * (migration v39) is a MODE on `experiments` that the driver switches
 * mid-session — fix the balance, then work on braking, same experiment — and
 * each arm records the kind it was created under in `experiment_versions.kind`,
 * which never changes afterwards. So:
 *
 *   - the list badges each row with its current focus (FocusBadge)
 *   - creation offers a starting focus, and a driver-focus experiment needs no
 *     base setup file
 *   - the workspace header carries the switcher, and the review dashboard
 *     leads with the metric that arm's kind is actually judged on
 *
 * The driver-focus fixtures below still hand-seed their arms, because the drill-arm
 * *authoring* form (issue #120 Phase 3) does not exist yet — the agent writes
 * drills through the chat. What they demonstrate is the read path: lap times
 * barely move between the two drill arms while the SPREAD halves, which is
 * the case a best-lap headline cannot express.
 */

const CAR_ID = 42;
const DRIVER_ID = 43;

/** Filename the drop story uploads and the Setups listing also contains. */
const DROPPED_SETUP_NAME = "quali_low_fuel.json";

/** Minimal ACC setup JSON — enough to clear `AccSetupJsonSchema`'s shape gate
 *  (carName + basicSetup), which is what the drop handler validates against. */
const ACC_SETUP_JSON = {
  carName: "huracan_gt3_evo2",
  basicSetup: { tyres: { tyreCompound: 0, tyrePressure: [49, 50, 49, 49] } },
};

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

function experiment(over: Partial<Experiment> & { id: number }): Experiment {
  return {
    seq: 1,
    gameId: "acc",
    name: "",
    carId: null,
    trackId: null,
    carName: "Huracan GT3",
    trackName: "Spa-Francorchamps",
    baseSetupPath: null,
    status: "active",
    // Focus is a mode, so the default here is the one every experiment opens on
    // unless the driver says otherwise.
    focus: "car",
    notes: null,
    createdAt: ago(86_400_000),
    updatedAt: ago(3_600_000),
    ...over,
  } as Experiment;
}

function version(over: Partial<ExperimentVersion> & { id: number; experimentId: number; version: number; label: string }): ExperimentVersion {
  return {
    setupPath: null,
    parentVersionId: null,
    appliedChanges: null,
    driverComment: null,
    notes: null,
    engine: null,
    setupSnapshot: null,
    kind: "setup",
    status: "active",
    createdAt: ago(3_600_000),
    lapCount: 0,
    bestLapMs: null,
    ...over,
  } as ExperimentVersion;
}

/** A stint of laps against one version. `spread` widens the lap-time scatter,
 *  which is the whole signal a driver-focus experiment is measuring. */
function stint(opts: { startId: number; experimentId: number; versionId: number; count: number; base: number; spread: number; startedMsAgo: number }) {
  const { startId, experimentId, versionId, count, base, spread, startedMsAgo } = opts;
  return Array.from({ length: count }, (_, i) => {
    // Deterministic pseudo-scatter — stories must not change between reloads.
    const jitter = (((Math.sin(i * 12.9898) * 43758.5453) % 1) + 1) % 1;
    return {
      id: startId + i,
      sessionId: 1,
      lapNumber: i + 1,
      lapTime: +(base + jitter * spread).toFixed(3),
      isValid: true,
      invalidReason: null,
      experimentId,
      experimentVersionId: versionId,
      experimentOuting: i < Math.ceil(count / 2) ? 1 : 2,
      experimentExcluded: false,
      experimentExcludedSource: null,
      createdAt: ago(startedMsAgo - i * 100_000),
      carId: "42",
      trackId: "7",
      sectorTimes: [30.1, 33.5, 30.6],
      processing: { state: "ready" as const, stage: null, error: null },
    };
  });
}

// ── Car-focus variant ───────────────────────────────────────────────────────
// Two arms, a real applied change between them, and the driver's verdict.

const carExperiment = experiment({
  id: CAR_ID,
  seq: 7,
  name: "Spa — rear stability on entry",
  baseSetupPath: "C:/setups/spa_race_dry.json",
});

const carVersions: ExperimentVersion[] = [
  version({
    id: 100,
    experimentId: CAR_ID,
    version: 1,
    label: "Base setup",
    setupPath: "C:/setups/spa_race_dry.json",
    createdAt: ago(7_200_000),
    lapCount: 8,
    bestLapMs: 138_420,
  }),
  version({
    id: 101,
    experimentId: CAR_ID,
    version: 2,
    label: "Softer rear ARB",
    setupPath: "C:/setups/spa_race_dry_v2.json",
    parentVersionId: 100,
    appliedChanges: JSON.stringify([
      {
        kind: "setup",
        component: "Rear anti-roll bar",
        paths: ["mechanicalBalance.aRBRear"],
        from: 5,
        to: 3,
        direction: "decrease",
        reason: "Free the rear on entry so it rotates before the front washes out",
      },
    ]),
    driverComment: "Rotates earlier, no snap. Happier.",
    notes: "Expect entry gain in T1/Les Combes, small loss on exit traction.",
    engine: "autotune",
    createdAt: ago(3_600_000),
    lapCount: 9,
    bestLapMs: 137_980,
  }),
];

const carLaps = [
  ...stint({ startId: 1000, experimentId: CAR_ID, versionId: 100, count: 8, base: 138.4, spread: 0.55, startedMsAgo: 7_000_000 }),
  ...stint({ startId: 1100, experimentId: CAR_ID, versionId: 101, count: 9, base: 137.98, spread: 0.5, startedMsAgo: 3_400_000 }),
];

// ── Driver-focus variant ────────────────────────────────────────────────────
// Same machinery, arms are drills. No setupPath anywhere — that is the point:
// the schema already allows a version with no setup file behind it.
//
// The lap times barely move between arms while the SPREAD halves, which is
// exactly the case lap time cannot express and `consistencySpreadSec` can.

const driverExperiment = experiment({
  id: DRIVER_ID,
  seq: 8,
  name: "Spa — brake-release consistency",
  carName: "Huracan GT3",
  focus: "driver",
});

const driverVersions: ExperimentVersion[] = [
  version({
    id: 200,
    experimentId: DRIVER_ID,
    kind: "drill",
    version: 1,
    label: "Baseline — drive normally",
    createdAt: ago(7_200_000),
    lapCount: 10,
    bestLapMs: 138_600,
  }),
  version({
    id: 201,
    experimentId: DRIVER_ID,
    kind: "drill",
    version: 2,
    label: "Trail-brake to the apex at Les Combes",
    parentVersionId: 200,
    appliedChanges: JSON.stringify([
      {
        kind: "drill",
        title: "Trail-brake to the apex at Les Combes",
        instruction: "Carry 10 bar of brake pressure past turn-in and release it progressively to zero at the apex, instead of releasing everything before you turn.",
        corners: ["T5 Les Combes"],
        reason: "Brake release point varies by 18m lap to lap here — the least repeatable corner on the lap.",
      },
    ]),
    driverComment: "Felt slower but the car placed the same every lap.",
    notes: "Predicted: brake-release scatter halves. Lap time unchanged — that is not the outcome being tested.",
    createdAt: ago(3_600_000),
    lapCount: 11,
    bestLapMs: 138_540,
  }),
];

const driverLaps = [
  ...stint({ startId: 2000, experimentId: DRIVER_ID, versionId: 200, count: 10, base: 138.6, spread: 1.4, startedMsAgo: 7_000_000 }),
  ...stint({ startId: 2100, experimentId: DRIVER_ID, versionId: 201, count: 11, base: 138.54, spread: 0.6, startedMsAgo: 3_400_000 }),
];

const allLaps = [...carLaps, ...driverLaps];

const versionSummary = (versionId: number): ExperimentVersionSummary => {
  const laps = allLaps.filter((lap) => lap.experimentVersionId === versionId);
  const times = laps.map((lap) => lap.lapTime);
  const step = versionId % 100;
  const corner = (offset: number) => ({ wearPerLap: 2.6 - step * 0.2 + offset / 10, coreTempC: 84 + offset - step, pressurePsi: 27.1 + offset / 10, peakBrakeTempC: 540 - offset * 40 });
  return {
    versionId,
    lapIds: laps.map((lap) => lap.id),
    bestLapSec: Math.min(...times),
    averageLapSec: times.reduce((sum, time) => sum + time, 0) / times.length,
    sectorAveragesSec: [41.9 - step * 0.1, 58.4 - step * 0.3, 38.3 + step * 0.04],
    fuelPerLap: 2.71 - step * 0.06,
    topSpeedMps: 71.4 + step * 0.3,
    corners: { FL: corner(1), FR: corner(2), RL: corner(3), RR: corner(4) },
  };
};

const lapMetrics = (laps: typeof allLaps): ExperimentLapMetric[] =>
  laps.map((l, i) => ({
    lapId: l.id,
    fuelPerLap: +(2.7 + Math.sin(i / 3) * 0.25).toFixed(2),
    tyreWear: +(3 + i * 1.2).toFixed(1),
  }));

const semanticIds = [
  "motion.position-x",
  "motion.position-z",
  "timing.distance-traveled",
  "motion.speed",
  "identity.track-id",
  "tire.temperature.surface.representative",
  "brakes.brake-temp",
  "tires.tire-pressure",
  "tires.tire-wear",
  "fuel.fuel",
] as const;

function lapTelemetry(lap: (typeof allLaps)[number], lapIndex: number): SemanticLapTelemetry {
  const sampleCount = 180;
  const start = Date.parse(lap.createdAt ?? new Date(0).toISOString());
  const values = (semanticId: string, value: unknown) => ({ semanticId, value, state: "ok", freshness: "fresh" });

  return {
    lapId: lap.id,
    requestedSemanticIds: [...semanticIds],
    sectorTimes: lap.sectorTimes,
    sectorStarts: [60, 120],
    insights: [],
    parseError: null,
    envelopes: Array.from({ length: sampleCount }, (_, index) => {
      const progress = index / (sampleCount - 1);
      const angle = progress * Math.PI * 2;
      const cornerLoad = Math.max(0, Math.sin(angle * 3));
      const lapOffset = lapIndex * 0.16;
      return {
        sequence: index,
        observedAt: { domain: "wall-clock", milliseconds: start + index * 16.667 },
        receivedAt: { domain: "wall-clock", milliseconds: start + index * 16.667 + 3 },
        simulator: "acc",
        values: [
          values("motion.position-x", Math.cos(angle) * (110 + 18 * Math.sin(angle * 2))),
          values("motion.position-z", Math.sin(angle) * (72 + 14 * Math.cos(angle * 3))),
          values("timing.distance-traveled", progress * 7_004),
          values("motion.speed", 54 + Math.cos(angle * 3) * 16 - cornerLoad * 8),
          values("identity.track-id", lap.trackId),
          values("tire.temperature.surface.representative", [82 + cornerLoad * 9 + lapOffset, 83 + cornerLoad * 8 + lapOffset, 78 + cornerLoad * 6 + lapOffset, 79 + cornerLoad * 7 + lapOffset]),
          values("brakes.brake-temp", [315 + cornerLoad * 245, 320 + cornerLoad * 250, 240 + cornerLoad * 170, 245 + cornerLoad * 175]),
          values("tires.tire-pressure", [27.2 + progress * 0.45, 27.3 + progress * 0.42, 26.9 + progress * 0.38, 27 + progress * 0.4]),
          values("tires.tire-wear", [0.04 + progress * 0.032, 0.042 + progress * 0.034, 0.035 + progress * 0.026, 0.036 + progress * 0.028]),
          values("fuel.fuel", 82 - progress * 2.7),
        ],
      };
    }),
  };
}

function armComparison(
  versions: ExperimentVersion[],
  opts: { aMean: number; bMean: number; n: [number, number]; pValue: number },
): ExperimentArmComparison {
  const [a, b] = versions;
  const deltaMean = Number((opts.bMean - opts.aMean).toFixed(3));
  const significant = opts.pValue < 0.05;
  return {
    metricId: "lapTimeSec",
    metricLabel: "Lap time",
    unit: "s",
    direction: "lower-better",
    a: { label: a.label, n: opts.n[0], mean: opts.aMean, min: opts.aMean - 0.3, max: opts.aMean + 0.3 },
    b: { label: b.label, n: opts.n[1], mean: opts.bMean, min: opts.bMean - 0.3, max: opts.bMean + 0.3 },
    deltaMean,
    ci: [deltaMean - 0.35, deltaMean + 0.35],
    ciReliable: true,
    pValue: opts.pValue,
    effectSize: significant ? -0.9 : -0.1,
    significance: significant ? "significant" : "not-significant",
    underpowered: false,
    favours: significant ? "b" : null,
    reason: null,
  };
}

function seededClient() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(["experiments", "acc"], [carExperiment, driverExperiment]);
  qc.setQueryData(["experiment", CAR_ID], carExperiment);
  qc.setQueryData(["experiment", DRIVER_ID], driverExperiment);
  qc.setQueryData(["experiment-tests", CAR_ID], carVersions);
  qc.setQueryData(["experiment-tests", DRIVER_ID], driverVersions);
  qc.setQueryData(["experiment-lap-metrics", CAR_ID], lapMetrics(carLaps));
  qc.setQueryData(["experiment-lap-metrics", DRIVER_ID], lapMetrics(driverLaps));
  qc.setQueryData(["experiment-actions", CAR_ID], []);
  qc.setQueryData(["experiment-actions", DRIVER_ID], []);
  qc.setQueryData(["laps", null], allLaps);
  for (const { id, experimentId } of [...carVersions, ...driverVersions]) qc.setQueryData(["experiment-lap-metrics", experimentId, "summary", id], versionSummary(id));
  qc.setQueryData(["laps", "acc"], allLaps);
  for (const [index, lap] of allLaps.entries()) {
    qc.setQueryData(["lap-semantic-telemetry", lap.id, "acc"], lapTelemetry(lap, index));
    qc.setQueryData(["lap-issues", lap.id], []);
  }
  // The list rows resolve a car's folder name to a display name via
  // `useAccCarName`. Seed it so a story never depends on the network: Storybook
  // has no API behind it, and an unseeded fetch leaves the list stuck on its
  // loading state instead of rendering.
  qc.setQueryData(["acc-cars"], [{ model: "huracan_gt3_evo2", name: "Huracan GT3" }]);
  qc.setQueryData(["settings"], DEFAULT_DISPLAY_SETTINGS);
  qc.setQueryData(["experiment-focus-history", CAR_ID], []);
  qc.setQueryData(["experiment-focus-history", DRIVER_ID], []);
  // ArmComparisonPanel defaults to the latest two versions; seed that pair.
  qc.setQueryData(["experiment-arm-comparison", CAR_ID, 100, 101, "lapTimeSec"], armComparison(carVersions, { aMean: 138.69, bMean: 138.27, n: [8, 9], pValue: 0.04 }));
  qc.setQueryData(["experiment-arm-comparison", DRIVER_ID, 200, 201, "lapTimeSec"], armComparison(driverVersions, { aMean: 138.94, bMean: 138.91, n: [10, 10], pValue: 0.82 }));
  for (const sessionId of [CAR_ID, DRIVER_ID]) {
    const threadId = `tune-session-${sessionId}`;
    qc.setQueryData(["chat-generations", threadId], { generations: [], activeThreadId: threadId });
    qc.setQueryData(["experiment-chat-history", sessionId, 1], []);
    qc.setQueryData(["chat-run-status", threadId], { status: "none" });
  }
  return qc;
}

function withClient(Story: React.ComponentType, qc: QueryClient) {
  const Comp = () => (
    <QueryClientProvider client={qc}>
      <div style={{ height: "100vh", background: "var(--app-bg)" }}>
        <ResponsiveWorkspace><Story /></ResponsiveWorkspace>
      </div>
    </QueryClientProvider>
  );
  const rootRoute = createRootRoute({ component: Comp });
  return <RouterProvider router={createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ["/"] }) })} />;
}

function withProviders(Story: React.ComponentType) {
  const qc = seededClient();
  const Comp = () => (
    <QueryClientProvider client={qc}>
      <GameStoryScope gameId="acc">
          <div style={{ height: "100vh", overflow: "hidden", background: "var(--app-bg)" }}>
            <ResponsiveWorkspace><Story /></ResponsiveWorkspace>
          </div>
      </GameStoryScope>
    </QueryClientProvider>
  );
  const rootRoute = createRootRoute({ component: Comp });
  // Root-only route tree, so the entry must be "/" — any deeper path simply
  // does not match and the story renders blank. These screens take their ids
  // as props and only use the router for navigation, which is a no-op here.
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ["/"] }) });
  return <RouterProvider router={router} />;
}

const meta: Meta = {
  title: "Dashboards/Experiments/Flow",
  parameters: { layout: "fullscreen" },
};
export default meta;

// ── 1. List ─────────────────────────────────────────────────────────────────

/** Both experiments side by side, each row badged with its current focus
 *  (FocusBadge) — the badge tracks `experiments.focus`, so it follows a
 *  mid-session switch rather than describing how the experiment started. */
export const ListBothVariants: StoryObj = {
  render: () => <ExperimentList gameId="acc" onOpen={() => {}} />,
  decorators: [(Story) => withProviders(Story)],
};

/** The empty state a new driver lands on. */
export const ListEmpty: StoryObj = {
  render: () => <ExperimentList gameId="acc" onOpen={() => {}} />,
  decorators: [
    (Story) => {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
      qc.setQueryData(["experiments", "acc"], []);
      qc.setQueryData(["settings"], DEFAULT_DISPLAY_SETTINGS);
      return withClient(Story, qc);
    },
  ],
};

// ── 1b. New-experiment modal: a dropped setup file ──────────────────────────

/**
 * The state after a driver drops a setup file into "New experiment".
 *
 * Worth a story of its own because it is pure client state — there is no route
 * that renders it and no query that produces it, so it was previously only
 * reachable by having the game installed and a real setup on disk.
 *
 * The file names its car, so the drop picks the car. Nothing is copied into the
 * game until the driver submits, so `place-setup` is never called.
 */
export const NewExperimentDroppedSetup: StoryObj = {
  render: () => <ExperimentList gameId="acc" onOpen={() => {}} />,
  decorators: [
    (Story) => {
      const qc = seededClient();
      qc.setQueryData(["setup-files", "acc"], {
        baseDir: "C:/Users/driver/Documents/Assetto Corsa Competizione/Setups",
        expectedDir: "C:/Users/driver/Documents/Assetto Corsa Competizione/Setups",
        files: [
          {
            carModel: "huracan_gt3_evo2",
            trackName: "spa",
            fileName: DROPPED_SETUP_NAME,
            absolutePath: `C:/Setups/huracan_gt3_evo2/spa/${DROPPED_SETUP_NAME}`,
            modifiedAt: "2026-01-01T12:00:00.000Z",
          },
        ],
        trackOptions: [
          { trackId: "spa", folder: "spa", name: "Spa-Francorchamps" },
          { trackId: "monza", folder: "monza", name: "Monza" },
        ],
        cars: [{ model: "huracan_gt3_evo2", name: "Huracan GT3", carId: "huracan_gt3_evo2" }],
      });
      return withClient(Story, qc);
    },
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: /New experiment/i }));
    // The modal is a portal, so it lands on document.body rather than inside
    // the canvas element.
    const modal = within(document.body);
    const input = document.body.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("file input not rendered");
    const file = new File([JSON.stringify(ACC_SETUP_JSON)], DROPPED_SETUP_NAME, { type: "application/json" });
    // `hidden` inputs reject userEvent.upload's visibility check — fireEvent is
    // what the real click-to-browse path ends up doing anyway.
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    fireEvent.change(input);
    // The name only appears after the file's text was read and validated.
    await modal.findByText(DROPPED_SETUP_NAME);
  },
};

// ── 2. Workspace ────────────────────────────────────────────────────────────

/** Car focus: two setup arms, the applied knob change on v2, driver comment. */
export const WorkspaceCarFocus: StoryObj = {
  render: () => <ExperimentWorkspace TrackPanel={AnalyseTrackPanel} gameId="acc" experimentId={CAR_ID} />,
  decorators: [(Story) => withProviders(Story)],
};

/**
 * The workspace of a DRIVER-focus experiment.
 *
 * Same screen as WorkspaceCarFocus — the point is what differs without any
 * separate "coaching" route existing: the header switcher reads Driver, and
 * the agent panel is titled Driver coach rather than Race engineer.
 *
 * Its arms are drills with no setup file, and the version rows render the
 * drill's title, target corner and instruction via the same
 * `AppliedChangesList` the car-focus variant uses.
 */
export const WorkspaceDriverFocus: StoryObj = {
  render: () => <ExperimentWorkspace TrackPanel={AnalyseTrackPanel} gameId="acc" experimentId={DRIVER_ID} />,
  decorators: [(Story) => withProviders(Story)],
};

// ── 3. Review ───────────────────────────────────────────────────────────────

/** Car focus, reviewing v2's stint — the arm the change was applied to. */
export const ReviewCarFocus: StoryObj = {
  render: () => <TestReviewPage gameId="acc" experimentId={CAR_ID} versionId={101} />,
  decorators: [(Story) => withProviders(Story)],
};

/** The same version against the one it was made from. */
export const ReviewBeforeAndAfter: StoryObj = {
  ...ReviewCarFocus,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Before and after" }));
    await expect(await canvas.findByRole("region", { name: "Before and after" })).toBeVisible();
  },
};

/** A base version has nothing to compare with. */
export const ReviewBaseVersion: StoryObj = {
  render: () => <TestReviewPage gameId="acc" experimentId={CAR_ID} versionId={100} />,
  decorators: [(Story) => withProviders(Story)],
};

/**
 * Driver focus, reviewing the drill arm. The laps here are ~0.06s apart on
 * best lap but half the spread of the baseline arm — so a lap-time read says
 * "no change" and the actual result is invisible on this screen today. This is
 * the concrete argument for the outcome-metric selector in Phase 3.
 */
export const ReviewDriverFocus: StoryObj = {
  render: () => <TestReviewPage gameId="acc" experimentId={DRIVER_ID} versionId={201} />,
  decorators: [(Story) => withProviders(Story)],
};

/** Returning to an older test must not reassign its new laps to the newer test. */
export const ReturnedToBaseReview: StoryObj = {
  render: (args) => {
    const qc = seededClient();
    const returnedLaps = allLaps.map((lap) =>
      lap.experimentVersionId === 100 ? { ...lap, createdAt: ago(1_000_000 - lap.lapNumber * 10_000) } : lap,
    );
    qc.setQueryData(["laps", "acc"], returnedLaps);
    qc.setQueryData(["experiment", CAR_ID], { ...carExperiment, headVersionId: 100 });
    const rootRoute = createRootRoute({
      component: () => (
        <QueryClientProvider client={qc}>
          <GameStoryScope gameId="acc">
              <Outlet />
          </GameStoryScope>
        </QueryClientProvider>
      ),
    });
    const workspaceRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/acc/experiments/$experimentId",
      component: () => <ExperimentWorkspace TrackPanel={AnalyseTrackPanel} gameId="acc" experimentId={CAR_ID} />,
    });
    const reviewRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/acc/experiments/$experimentId/review",
      validateSearch: validateTuneReviewSearch,
      component: () => {
        const { versionId, laps } = reviewRoute.useSearch();
        const lapIds = (laps ?? "").split(",").map(Number).filter(Number.isFinite);
        return <TestReviewPage gameId="acc" experimentId={CAR_ID} versionId={versionId} lapIds={lapIds} />;
      },
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([workspaceRoute, reviewRoute]),
      history: createMemoryHistory({ initialEntries: [typeof args.initialEntry === "string" ? args.initialEntry : `/acc/experiments/${CAR_ID}`] }),
    });
    return <RouterProvider router={router} />;
  },
};

/** Explicit test membership wins over a conflicting transient stint and focus lap. */
export const ReviewVersionOverridesLapList: StoryObj = {
  ...ReturnedToBaseReview,
  args: { initialEntry: `/acc/experiments/${CAR_ID}/review?versionId=100&laps=1100,1102&lap=1100` },
};

/** Unknown, duplicate, and other-experiment IDs must not expand a live-stint review. */
export const ReviewExplicitLapList: StoryObj = {
  ...ReturnedToBaseReview,
  args: { initialEntry: `/acc/experiments/${CAR_ID}/review?laps=1002,1004,2000,9999,1002` },
};

/** An unknown selected test must not silently analyse HEAD or the explicit list. */
export const ReviewUnknownTest: StoryObj = {
  ...ReturnedToBaseReview,
  args: { initialEntry: `/acc/experiments/${CAR_ID}/review?versionId=9999&laps=1000,1002` },
};

/** No selection must not silently analyse HEAD. */
export const ReviewWithoutSelection: StoryObj = {
  ...ReturnedToBaseReview,
  args: { initialEntry: `/acc/experiments/${CAR_ID}/review` },
};
