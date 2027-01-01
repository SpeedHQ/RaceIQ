import { MOTEC_SESSION_SOURCE } from "@raceiq/shared/integrations/motec";
import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { MetricRate, StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { LapMeta, SessionMeta, SessionRecap } from "@raceiq/shared/racing/sessions/types";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { StintSummaryTable } from "@raceiq/race-strategy/ui";
import { SessionsPage } from "@raceiq/sessions-page/ui";
import { ResponsiveWorkspace } from "../components/ResponsiveWorkspace";
import { GameStoryScope } from "./GameStoryScope";
import { AcEvoSetupImport } from "../components/import/AcEvoSetupImport";

const gameId = "ac-evo";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});

function makeLaps(sessionId: number, count: number, base: number): LapMeta[] {
  return Array.from({ length: count }, (_, i) => ({
    id: sessionId * 100 + i,
    sessionId,
    lapNumber: i + 1,
    lapTime: +(base + Math.sin(i) * 0.4).toFixed(3),
    isValid: i !== 0,
    classification: null,
    invalidReason: i === 0 ? "outlap" : undefined,
    carId: "42",
    trackId: "7",
    sectorTimes: sessionId === 2 ? undefined : [30.1, 33.5, 30.6],
    createdAt: new Date(Date.now() - (count - i) * 95_000).toISOString(),
    processing: { state: "ready", stage: null, error: null },
  }));
}

// Three recorded sessions (practice and qualifying form one event) and two MoTeC imports. The imports carry the same
// shape as a recorded session — the only discriminator is `source`, which is
// exactly what the tab filter keys on, so the story proves the split rather
// than faking two different row types.
const sessions = [
  {
    id: 1,
    gameId,
    trackId: "7",
    carId: "42",
    lapCount: 6,
    bestLapTime: 94.201,
    sessionType: "practice",
    notes: "Long run on used tyres",
    source: null,
    processing: { state: "ready", stage: null, error: null },
    createdAt: new Date(Date.now() - 3_600_000).toISOString(),
  },
  {
    id: 2,
    gameId,
    trackId: "12",
    carId: "43",
    lapCount: 4,
    bestLapTime: 412.887,
    sessionType: "race",
    notes: null,
    source: null,
    processing: { state: "ready", stage: null, error: null },
    createdAt: new Date(Date.now() - 7_200_000).toISOString(),
  },
  {
    id: 3,
    gameId,
    trackId: "7",
    carId: "42",
    lapCount: 3,
    bestLapTime: 93.118,
    sessionType: "practice",
    notes: "Coach reference lap (MoTeC)",
    source: MOTEC_SESSION_SOURCE,
    processing: { state: "ready", stage: null, error: null },
    createdAt: new Date(Date.now() - 1_800_000).toISOString(),
  },
  {
    id: 4,
    gameId,
    trackId: "12",
    carId: "43",
    lapCount: 2,
    bestLapTime: 408.442,
    sessionType: "qualifying",
    notes: null,
    source: MOTEC_SESSION_SOURCE,
    processing: { state: "ready", stage: null, error: null },
    createdAt: new Date(Date.now() - 900_000).toISOString(),
  },
  {
    id: 5,
    gameId,
    trackId: "7",
    carId: "42",
    lapCount: 5,
    bestLapTime: 92.8,
    sessionType: "qualifying",
    notes: null,
    source: null,
    processing: { state: "ready", stage: null, error: null },
    createdAt: new Date(Date.now() - 3_000_000).toISOString(),
  },
] as unknown as SessionMeta[];

const laps = [...makeLaps(5, 5, 92.8), ...makeLaps(1, 6, 94.2), ...makeLaps(2, 4, 412.9), ...makeLaps(3, 3, 93.1), ...makeLaps(4, 2, 408.4)];

queryClient.setQueryData(["sessions", gameId], sessions);
queryClient.setQueryData(["laps", gameId], laps);
queryClient.setQueryData(["resolve-names", gameId, JSON.stringify(["7", "12"]), JSON.stringify(["42", "43"])], {
  trackNames: { "7": "Spa-Francorchamps", "12": "Nürburgring" },
  carNames: { "42": "Huracan GT3", "43": "BMW M4 GT3" },
});
queryClient.setQueryData(["resolve-names", null, JSON.stringify(["7", "12"]), JSON.stringify(["42", "43"])], {
  trackNames: { "7": "Spa-Francorchamps", "12": "Nürburgring" },
  carNames: { "42": "Huracan GT3", "43": "BMW M4 GT3" },
});

function sectors(times: number[], status: "record" | "session-best"): NonNullable<SessionRecap["sectors"]> {
  return times.map((time, index) => ({ index: index + 1, bestLapSec: time, sessionBestSec: time, allTimeBestSec: null, status }));
}

function rate(value: number, unit: MetricRate["unit"]): MetricRate {
  return { value, unit, eligibleLaps: 3, source: "current-stint", provisional: false, unavailableReason: null };
}

function makeStint(sessionId: number, ordinal: number, firstLapNumber: number, lastLapNumber: number, averageLapSeconds: number | null): StintSummary {
  const wear = rate(0.004, "wearFraction/lap");
  return {
    id: `${sessionId}-${ordinal}`, sessionId, driverKey: "local-player", ordinal, status: "completed", gameId, trackId: "7", carId: "42", pi: null,
    compounds: [null, null, null, null],
    compatibility: { fuelSemanticVersion: null, tireSemanticVersions: [null, null, null, null], setupKey: null, conditions: { weather: null, airTemperatureC: null, trackTemperatureC: null } },
    startedAt: new Date().toISOString(), endedAt: null, firstLapNumber, lastLapNumber, boundary: { reason: "pit-visit", confidence: "observed" },
    completedLaps: lastLapNumber - firstLapNumber + 1, fuel: rate(2.61, "L/lap"), tires: [wear, wear, wear, wear], measuredFuelUsed: null, fuelUnit: "L", fuelCoverage: "complete",
    averageLapSeconds, paceLaps: 2, exclusions: [], algorithmVersion: "storybook", revision: 1,
  };
}

queryClient.setQueryData(queryKeys.sessionResult(1, gameId), {
  sessionType: "race", classification: "finished", finishingPosition: 4, qualifyingPosition: null,
  events: [
    { sequence: 1, eventType: "position-change", lapNumber: 1, positionAfter: 6, service: "unknown" },
    { sequence: 2, eventType: "penalty", lapNumber: 2, service: "unknown", source: { penaltyType: "time", penaltyTime: 2.5 } },
  ],
});
queryClient.setQueryData(["session-recap", 1, gameId], { sessionId: 1, sectors: sectors([30.1, 33.5, 30.6], "session-best") });
queryClient.setQueryData(["session-recap", 5, gameId], { sessionId: 5, sectors: sectors([29.4, 33.1, 30.3], "record") });
queryClient.setQueryData(["session-recap", 2, gameId], { sessionId: 2, sectors: null });
queryClient.setQueryData(["strategy-stints", gameId, 1], { stints: [makeStint(1, 1, 1, 3, 94.6), makeStint(1, 2, 4, 6, 94.3)] });
queryClient.setQueryData(["strategy-stints", gameId, 5], { stints: [makeStint(5, 1, 1, 5, null)] });
queryClient.setQueryData(["strategy-stints", gameId, 2], { stints: [] });

const outline = Array.from({ length: 80 }, (_, index) => {
  const angle = (index / 79) * Math.PI * 2;
  const radius = 400 + Math.sin(angle * 3) * 110 + Math.cos(angle * 2) * 70;
  return { x: Math.cos(angle) * radius * 0.7, z: Math.sin(angle) * radius };
});
for (const trackId of ["7", "12"]) queryClient.setQueryData([...queryKeys.trackOutline(trackId), gameId], outline);

/** The tab is a URL search param, so each story mounts its own history entry. */
function withRouter(Story: React.ComponentType, initialEntry: string) {
  const Comp = () => <Story />;
  const rootRoute = createRootRoute({ component: Comp });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  return <RouterProvider router={router} />;
}

const meta: Meta<typeof SessionsPage> = {
  title: "Dashboards/Sessions",
  component: SessionsPage,
  args: { SetupImport: AcEvoSetupImport, StintTable: StintSummaryTable },
  decorators: [
    (Story) => (
      <GameStoryScope gameId={gameId}>
        <QueryClientProvider client={queryClient}>
          <div style={{ height: "100vh", background: "var(--app-bg)" }}>
            <ResponsiveWorkspace><Story /></ResponsiveWorkspace>
          </div>
        </QueryClientProvider>
      </GameStoryScope>
    ),
  ],
  parameters: { layout: "fullscreen" },
};

export default meta;
type Story = StoryObj<typeof SessionsPage>;

export const Recorded: Story = {
  decorators: [(Story) => withRouter(Story, "/ac-evo/sessions")],
};

export const Imported: Story = {
  decorators: [(Story) => withRouter(Story, "/ac-evo/sessions?tab=imported")],
};
