import type { HistoricalBaseline, MetricRate, PitEstimateRecord, StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { RacePlan } from "@raceiq/race-strategy-core/contracts/race-plan";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import type { AnalysisTelemetryModel } from "@raceiq/shared/games/types";
import { type QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { type ComponentType, type ReactNode, useState } from "react";
import { ResponsiveWorkspace } from "../components/ResponsiveWorkspace";
import { RaceStrategyProvider, useRaceStrategyHost } from "@raceiq/race-strategy/ui";
import type { RaceStrategyHost } from "@raceiq/race-strategy/contracts";
import { RaceStrategyHostProvider } from "../features/race-strategy-host";

interface LiveDashboardStoryFrameProps {
  queryClient: QueryClient;
  story: ComponentType;
  activePlans?: RacePlan[];
  strategyEvidence?: { stints: StintSummary[]; estimates: PitEstimateRecord[]; baseline: HistoricalBaseline };
  analysisTelemetry?: AnalysisTelemetryModel;
}

const emptyRate: MetricRate = { value: null, unit: "L/lap", eligibleLaps: 0, source: null, provisional: false, unavailableReason: "no-history" };
const emptyBaseline: HistoricalBaseline = {
  fuel: emptyRate,
  tires: [emptyRate, emptyRate, emptyRate, emptyRate],
  evidence: [],
  lastObservedAt: null,
  limitations: [],
  historyRevision: 0,
};

function useStorySessions() {
  return useQuery<SessionMeta[]>({
    queryKey: ["storybook-sessions"],
    queryFn: async () => [],
    initialData: [],
    enabled: false,
  });
}

function useStoryTracks() {
  return useQuery<{ id: string; name: string; variant?: string }[]>({
    queryKey: ["storybook-tracks"],
    queryFn: async () => [],
    initialData: [],
    enabled: false,
  });
}

function useStoryCars() {
  return useQuery<{ id: string; name: string }[]>({
    queryKey: ["storybook-cars"],
    queryFn: async () => [],
    initialData: [],
    enabled: false,
  });
}

function StoryOfflineHost({ children, activePlans, strategyEvidence, analysisTelemetry }: { children: ReactNode; activePlans?: RacePlan[]; strategyEvidence?: LiveDashboardStoryFrameProps["strategyEvidence"]; analysisTelemetry?: AnalysisTelemetryModel }) {
  const host = useRaceStrategyHost();
  const storyHost: RaceStrategyHost = {
    ...host,
    ...(analysisTelemetry ? { analysisTelemetry } : {}),
    useSessions: useStorySessions,
    useTracksForGame: useStoryTracks,
    useCarsForGame: useStoryCars,
    api: {
      generationEvidence: async () => ({
        baseline: null,
        readiness: { sessionsConsidered: 1, stintsConsidered: 1, completedLaps: 1, fuelLaps: 0, tireLaps: 0, paceLaps: 0, liveStintIncluded: true, exclusions: [{ reason: "invalid-lap", count: 1 }], missing: ["fuel", "tires", "pace"] },
      }),
      optimizeRacePlan: async () => ({ ok: true, data: { plans: [], forecastSource: "none" } }),
      getPaceEvidence: async () => ({
        cells: [],
        pitTime: { inLapLossSeconds: 0, outLapLossSeconds: 0, laneLossSeconds: 20, serviceBaseSeconds: 5, fuelSecondsPerUnit: 0, tyreChangeSeconds: 0, energySecondsPerFraction: 0, serviceComposition: "sum", standardError: 0, stops: 0, source: "settings" },
        asOf: "2026-12-01T18:30:00.000Z",
        backfill: { pending: 0, done: true },
      }),
      listPlans: async () => ({ plans: activePlans ?? [] }),
      listPlanSummaries: async () => ({
        plans: (activePlans ?? []).map((plan) => ({
          id: plan.id,
          name: plan.name,
          gameId: plan.gameId,
          carId: plan.carId,
          trackId: plan.trackId,
          pi: plan.pi,
          totalLaps: plan.totalLaps,
          stintCount: plan.stints.length,
          weather: plan.weather ?? "any",
          createdAt: plan.createdAt,
          updatedAt: plan.updatedAt,
        })),
      }),
      getPlan: async (id) => {
        const plan = activePlans?.find((candidate) => candidate.id === id);
        if (!plan) throw new Error("Storybook plan fixture unavailable");
        return { plan };
      },
      activePlans: async () => ({ plans: activePlans ?? [] }),
      sessionStrategy: async () => ({ strategy: null }),
      racePlanExecution: async () => null,
      strategySnapshot: async () => { throw new Error("Storybook snapshot fixture unavailable"); },
      adoptRecalculated: async () => ({ ok: false, status: 409, body: null }),
      keepRacePlan: async () => ({ ok: false, status: 409, body: null }),
      savePlan: async () => { throw new Error("Storybook data is read-only"); },
      deletePlan: async () => { throw new Error("Storybook data is read-only"); },
      setActivePlan: async () => { throw new Error("Storybook data is read-only"); },
      recalculatePlan: async () => { throw new Error("Storybook data is read-only"); },
      stints: async () => ({ stints: strategyEvidence?.stints ?? [] }),
      lapMetrics: async () => ({ laps: [] }),
      estimates: async () => ({ estimates: strategyEvidence?.estimates ?? [], nextCursor: strategyEvidence ? "older" : null }),
      baseline: async () => ({ baseline: strategyEvidence?.baseline ?? emptyBaseline }),
      clearEstimates: async () => { throw new Error("Storybook data is read-only"); },
      adoptChat: async () => { throw new Error("Storybook data is read-only"); },
      listPipelineEvents: async () => [],
    },
  };
  return <RaceStrategyProvider value={storyHost}>{children}</RaceStrategyProvider>;
}

export function LiveDashboardStoryFrame({ queryClient, story: Story, activePlans, strategyEvidence, analysisTelemetry }: LiveDashboardStoryFrameProps) {
  const [router] = useState(() => {
    const rootRoute = createRootRoute({ component: () => <Story /> });
    return createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
  });

  return (
    <QueryClientProvider client={queryClient}>
      <div className="h-screen bg-app-bg text-app-text">
        <ResponsiveWorkspace>
          <RaceStrategyHostProvider>
            <StoryOfflineHost activePlans={activePlans} strategyEvidence={strategyEvidence} analysisTelemetry={analysisTelemetry}><RouterProvider router={router} /></StoryOfflineHost>
          </RaceStrategyHostProvider>
        </ResponsiveWorkspace>
      </div>
    </QueryClientProvider>
  );
}
