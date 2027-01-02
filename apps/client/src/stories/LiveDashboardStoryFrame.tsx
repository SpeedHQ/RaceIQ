import type { HistoricalBaseline, MetricRate, PitEstimateRecord, StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { RacePlan } from "@raceiq/shared/racing/strategy/race-plan";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { Hono } from "hono";
import { type ComponentType, useState } from "react";
import { ResponsiveWorkspace } from "../components/ResponsiveWorkspace";
import { racePlanSummary } from "@raceiq/shared/test-support/race-plan-summary";
import { emptyPaceEvidence } from "./race-strategy-fixtures";
import { addStandingsAnswers, type StandingsBoard } from "./screen-standings-api";
import { EngineerVoiceProvider } from "@raceiq/live-engineer/ui";
import { useStoryApi } from "./story-api";

interface LiveDashboardStoryFrameProps {
  queryClient: QueryClient;
  story: ComponentType;
  activePlans?: RacePlan[];
  standings?: StandingsBoard;
  strategyEvidence?: { stints: StintSummary[]; estimates: PitEstimateRecord[]; baseline: HistoricalBaseline };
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

const readOnly = { error: "Storybook data is read-only" };

function createOfflineApi(plans: RacePlan[], evidence: LiveDashboardStoryFrameProps["strategyEvidence"]) {
  return new Hono()
    .get("/api/sessions", (c) => c.json([]))
    .get("/api/tracks", (c) => c.json([]))
    .get("/api/cars", (c) => c.json([]))
    .get("/api/acc/cars", (c) => c.json([]))
    .get("/api/ac-evo/cars", (c) => c.json([]))
    .get("/api/race-plans/generation-evidence", (c) => c.json({
      baseline: null,
      readiness: { sessionsConsidered: 1, stintsConsidered: 1, completedLaps: 1, fuelLaps: 0, tireLaps: 0, paceLaps: 0, liveStintIncluded: true, exclusions: [{ reason: "invalid-lap", count: 1 }], missing: ["fuel", "tires", "pace"] },
    }))
    .post("/api/race-plans/optimize", (c) => c.json({ plans: [], forecastSource: "none" }))
    .get("/api/race-strategy/pace-evidence", (c) => c.json(emptyPaceEvidence))
    .get("/api/race-strategy/snapshot", (c) => c.json({ error: "Storybook snapshot fixture unavailable" }, 503))
    .get("/api/race-plans", (c) => c.json({ plans }))
    .get("/api/race-plans/summaries", (c) => c.json({ plans: plans.map(racePlanSummary) }))
    .get("/api/race-plans/active", (c) => c.json({ plans }))
    .get("/api/race-plans/:id", (c) => {
      const plan = plans.find((candidate) => candidate.id === c.req.param("id"));
      return plan ? c.json(plan) : c.json({ error: "Storybook plan fixture unavailable" }, 503);
    })
    .post("/api/race-plans/:id/adopt-recalculated", (c) => c.json(null, 409))
    .post("/api/race-plans/:id/keep", (c) => c.json(null, 409))
    .on(["POST", "PUT", "DELETE"], ["/api/race-plans", "/api/race-plans/*"], (c) => c.json(readOnly, 503))
    .get("/api/sessions/:id/race-strategy", (c) => c.json({ strategy: null }))
    .get("/api/sessions/:id/race-plan-execution", (c) => c.json(null))
    .get("/api/sessions/:id/stints", (c) => c.json({ stints: evidence?.stints ?? [] }))
    .get("/api/sessions/:id/stint-lap-metrics", (c) => c.json({ laps: [] }))
    .get("/api/sessions/:id/pit-estimates", (c) => c.json({ estimates: evidence?.estimates ?? [], nextCursor: evidence ? "older" : null }))
    .delete("/api/sessions/:id/pit-estimates", (c) => c.json(readOnly, 503))
    .get("/api/sessions/:id/strategy-baseline", (c) => c.json({ baseline: evidence?.baseline ?? emptyBaseline }))
    .get("/api/events", (c) => c.json([]));
}

export function LiveDashboardStoryFrame({ queryClient, story: Story, activePlans, standings, strategyEvidence }: LiveDashboardStoryFrameProps) {
  useStoryApi(() => {
    const api = createOfflineApi(activePlans ?? [], strategyEvidence);
    return standings ? addStandingsAnswers(api, standings) : api;
  });
  const [router] = useState(() => {
    const rootRoute = createRootRoute({ component: () => <EngineerVoiceProvider><Story /></EngineerVoiceProvider> });
    return createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
  });

  return (
    <QueryClientProvider client={queryClient}>
      <div className="h-screen bg-app-bg text-app-text">
        <ResponsiveWorkspace>
          <RouterProvider router={router} />
        </ResponsiveWorkspace>
      </div>
    </QueryClientProvider>
  );
}
