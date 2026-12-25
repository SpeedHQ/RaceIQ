import type { Meta, StoryObj } from "@storybook/react";
import type { ComponentType, ReactNode } from "react";
import { useState } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { GameId } from "@raceiq/shared/games/ids";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import type { MetricRate, StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { RacePlan, RacePlanBaseline, RacePlanInput, RacePlanSummary } from "@raceiq/shared/racing/strategy/race-plan";
import type { RaceStrategyChatProps, RaceStrategyHost } from "@raceiq/race-strategy/contracts";
import { RaceStrategiesPage, RaceStrategyProvider, useRaceStrategyHost } from "@raceiq/race-strategy/ui";
import { RaceStrategyHostProvider } from "../features/race-strategy-host";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { GameStoryScope } from "./GameStoryScope";

const gameId: GameId = "acc";
const carId = "porsche_992_gt3_r";
const trackId = "spa";
const otherTrackId = "monza";
const sessionId = 7;
const driverKey = "storybook-driver";
const fixtureTimestamp = "2026-12-01T18:30:00.000Z";
const compounds: StintSummary["compounds"] = ["dry_compound", "dry_compound", "dry_compound", "dry_compound"];

function metricRate(value: number, unit: MetricRate["unit"]): MetricRate {
  return { value, unit, eligibleLaps: 8, source: "history", provisional: false, unavailableReason: null };
}

const evidence: StintSummary = {
  id: "storybook-stint-1", sessionId, driverKey, ordinal: 1, status: "completed", gameId, trackId, carId, pi: null,
  compounds,
  compatibility: {
    fuelSemanticVersion: "storybook:fuel-L-v1",
    tireSemanticVersions: ["storybook:wear-v1", "storybook:wear-v1", "storybook:wear-v1", "storybook:wear-v1"],
    virtualEnergySemanticVersion: null,
    setupKey: null,
    conditions: { weather: null, airTemperatureC: 22, trackTemperatureC: 31 },
  },
  startedAt: fixtureTimestamp, endedAt: fixtureTimestamp, firstLapNumber: 1, lastLapNumber: 10,
  boundary: { reason: "pit-entry", confidence: "observed" }, completedLaps: 10,
  fuel: metricRate(2.86, "L/lap"),
  tires: [metricRate(0.0042, "wearFraction/lap"), metricRate(0.0047, "wearFraction/lap"), metricRate(0.0031, "wearFraction/lap"), metricRate(0.0034, "wearFraction/lap")],
  measuredFuelUsed: 28.6, fuelUnit: "L", fuelCoverage: "complete", averageLapSeconds: 138.412, paceLaps: 9,
  exclusions: [], algorithmVersion: "storybook", revision: 1,
};

const baseline: RacePlanBaseline = {
  gameId, carId, trackId, pi: null, fuelUnit: "L", compounds, compatibility: evidence.compatibility,
  fuel: evidence.fuel, tires: evidence.tires, averageLapSeconds: evidence.averageLapSeconds, paceLaps: evidence.paceLaps,
  weather: "dry", sources: [evidence],
};

const sessions: SessionMeta[] = [{
  id: sessionId, gameId, trackId, carId, lapCount: 10, bestLapTime: 137.951, sessionType: "practice",
  ownership: "mine", processing: { state: "ready", stage: null, error: null }, createdAt: fixtureTimestamp,
}];

function savedPlan(id: string, name: string, updatedAt: string, stintEnds: number[], plan: Partial<RacePlan> = {}): RacePlan {
  const totalLaps = stintEnds.at(-1)!;
  return {
    id, name, gameId, carId, trackId, pi: null, totalLaps, raceLength: { mode: "laps" }, weather: "any", fuelUnit: "L", notes: "",
    generation: { fuelCapacity: 120, fuelReserve: 3, energyReserveFraction: 0, safetyMarginFraction: 0.03 },
    createdAt: updatedAt, updatedAt,
    stints: stintEnds.map((endLap, index) => ({
      endLap, startFuel: index === 0 ? 70 : 65, compounds, sourceSessionId: sessionId, sourceStintId: evidence.id, evidence,
      ...(index > 0 && index % 2 === 1 ? { changeTires: false } : {}),
    })),
    ...plan,
  };
}

const sprintPlans = (): RacePlan[] => [
  savedPlan("plan-sprint", "Spa sprint, one stop", "2026-12-07T20:15:00.000Z", [20, 38]),
  savedPlan("plan-endurance", "Spa 3 hours, three stops", "2026-12-06T09:42:00.000Z", [20, 40, 60, 78]),
  savedPlan("plan-other-track", "Monza short race", "2026-12-02T14:05:00.000Z", [14, 26], { trackId: otherTrackId }),
];

function summaryOf(plan: RacePlan): RacePlanSummary {
  return {
    id: plan.id, name: plan.name, gameId: plan.gameId, carId: plan.carId, trackId: plan.trackId, pi: plan.pi,
    totalLaps: plan.totalLaps, stintCount: plan.stints.length, weather: plan.weather ?? "any", createdAt: plan.createdAt, updatedAt: plan.updatedAt,
  };
}

function planFromInput(input: RacePlanInput, id: string, createdAt: string): RacePlan {
  const now = new Date().toISOString();
  return {
    ...input, id, createdAt, updatedAt: now,
    stints: input.stints.map((stint) => ({ ...stint, evidence: stint.sourceStintId === evidence.id ? evidence : null })),
  };
}

/** Stateful in-memory API so saving, duplicating, deleting and pinning work inside the story. */
function useFakeApi(initialPlans: RacePlan[], hasEvidence: boolean, saveNeverResolves = false): RaceStrategyHost["api"] {
  const [store] = useState(() => ({ plans: new Map(initialPlans.map((plan) => [plan.id, plan])), active: new Set<string>(), next: 1 }));
  const missing = () => Promise.reject(new Error("Race plan not found"));
  return {
    generationEvidence: async ({ carId: car, trackId: track }) => {
      const ready = hasEvidence && car === carId && track === trackId;
      return {
        baseline: ready ? baseline : null,
        readiness: ready
          ? { sessionsConsidered: 1, stintsConsidered: 1, completedLaps: 12, fuelLaps: 12, tireLaps: 12, paceLaps: 10, liveStintIncluded: false, exclusions: [], missing: [] }
          : { sessionsConsidered: 0, stintsConsidered: 0, completedLaps: 0, fuelLaps: 0, tireLaps: 0, paceLaps: 0, liveStintIncluded: false, exclusions: [], missing: ["laps", "fuel", "tires", "pace"] },
      };
    },
    optimizeRacePlan: async () => ({ ok: true, data: { plans: [], forecastSource: "none" } }),
    getPaceEvidence: async () => ({
      cells: [],
      pitTime: { inLapLossSeconds: 0, outLapLossSeconds: 0, laneLossSeconds: 20, serviceBaseSeconds: 5, fuelSecondsPerUnit: 0, tyreChangeSeconds: 0, energySecondsPerFraction: 0, serviceComposition: "sum", standardError: 0, stops: 0, source: "settings" },
      asOf: "2026-12-01T18:30:00.000Z",
      backfill: { pending: 0, done: true },
    }),
    listPlans: async () => ({ plans: [...store.plans.values()] }),
    listPlanSummaries: async () => ({ plans: [...store.plans.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(summaryOf) }),
    getPlan: async (id) => store.plans.get(id) ?? missing(),
    activePlans: async () => ({ plans: [...store.active].flatMap((id) => store.plans.get(id) ?? []) }),
    sessionStrategy: async () => ({ strategy: null }),
      racePlanExecution: async () => null,
      strategySnapshot: async () => { throw new Error("Storybook snapshot fixture unavailable"); },
      adoptRecalculated: async () => ({ ok: false, status: 409, body: null }),
      keepRacePlan: async () => ({ ok: false, status: 409, body: null }),
    savePlan: async (input, id) => {
      if (saveNeverResolves) await new Promise<never>(() => {});
      const existing = id ? store.plans.get(id) : undefined;
      const plan = planFromInput(input, id ?? `storybook-plan-${store.next++}`, existing?.createdAt ?? new Date().toISOString());
      store.plans.set(plan.id, plan);
      return plan;
    },
    deletePlan: async (id) => {
      store.plans.delete(id);
      store.active.delete(id);
      return { deleted: true };
    },
    setActivePlan: async ({ carId: car, trackId: track, planId }) => {
      for (const id of store.active) {
        const plan = store.plans.get(id);
        if (plan?.carId === car && plan.trackId === track) store.active.delete(id);
      }
      if (planId) store.active.add(planId);
      return { plan: planId ? store.plans.get(planId) ?? null : null };
    },
    recalculatePlan: async (id, generation) => {
      const plan = store.plans.get(id);
      if (!plan) return missing();
      const { id: _id, createdAt: _created, updatedAt: _updated, ...input } = plan;
      return { draft: { ...input, generation, stints: plan.stints.map(({ evidence: _evidence, baseline: _baseline, ...stint }) => stint) }, sources: [evidence] };
    },
    stints: async () => ({ stints: [evidence] }),
    lapMetrics: async () => ({ laps: [] }),
    estimates: async () => ({ estimates: [], nextCursor: null }),
    baseline: async () => ({ baseline: null }),
    clearEstimates: async () => ({ cleared: 0 }),
    adoptChat: async () => ({ adopted: false }),
    listPipelineEvents: async () => [],
  };
}

type StrategistVariant = "real" | "empty" | "conversation";

function EmptyStrategistChat({ emptyState, className }: RaceStrategyChatProps) {
  return <div data-testid="fake-strategist-chat" className={className}>{emptyState}</div>;
}

function ChatBubble({ from, children }: { from: "driver" | "strategist"; children: ReactNode }) {
  return <p className={`my-2 max-w-[85%] rounded px-3 py-2 text-app-subtext ${from === "driver" ? "ml-auto bg-app-accent/20" : "border border-app-border"}`}>{children}</p>;
}

function ConversationStrategistChat({ body, ToolCall, className }: RaceStrategyChatProps) {
  const [baseRevision] = useState(() => Number(body().draftRevision));
  const complete = { type: "complete" };
  return <div data-testid="fake-strategist-chat" className={`space-y-1 overflow-y-auto p-4 ${className ?? ""}`}>
    <ChatBubble from="driver">How many stops do I need for 38 laps?</ChatBubble>
    <ToolCall toolName="list_stint_history" toolCallId="call-history" args={{}} result={{ ok: true, stints: [] }} status={complete} />
    <ToolCall toolName="simulate_plan" toolCallId="call-sim" args={{}} result={{ ok: true, label: "Two stops", stops: 2, totalLaps: 38 }} status={complete} />
    <ChatBubble from="strategist">Two stops fit your fuel and tire wear. I will add a note so the pit crew sees it.</ChatBubble>
    <ToolCall toolName="update_plan_draft" toolCallId="call-edit" args={{}} status={complete}
      result={{ ok: true, editId: "edit-applied", baseRevision, summary: "Added a pit note", changes: [{ path: "notes", from: "", to: "Box on lap 20 and 38." }], baselines: [] }} />
    <ChatBubble from="driver">Make the race wet instead.</ChatBubble>
    <ToolCall toolName="update_plan_draft" toolCallId="call-stale" args={{}} status={complete}
      result={{ ok: true, editId: "edit-stale", baseRevision: baseRevision - 1, summary: "Switched the plan to wet weather", changes: [{ path: "weather", from: "any", to: "wet" }], baselines: [] }} />
    <ToolCall toolName="update_plan_draft" toolCallId="call-failed" args={{}} result={{ ok: false, message: "Stint 2 cannot start with more fuel than the tank holds." }} status={complete} />
    <ChatBubble from="strategist">That last change did not fit the tank. Want me to shorten stint 2?</ChatBubble>
    <ToolCall toolName="simulate_plan" toolCallId="call-running" args={{}} status={{ type: "running" }} />
  </div>;
}

const strategistChats: Record<Exclude<StrategistVariant, "real">, RaceStrategyHost["StrategistChat"]> = {
  empty: EmptyStrategistChat,
  conversation: ConversationStrategistChat,
};

interface StoryHostProps {
  plans: RacePlan[];
  hasEvidence: boolean;
  saveNeverResolves: boolean;
  strategist: StrategistVariant;
  children: ReactNode;
}

function StoryHost({ plans, hasEvidence, saveNeverResolves, strategist, children }: StoryHostProps) {
  const host = useRaceStrategyHost();
  const api = useFakeApi(plans, hasEvidence, saveNeverResolves);
  const [storyHost] = useState<RaceStrategyHost>(() => ({
    ...host,
    api,
    ...(strategist === "real" ? {} : { StrategistChat: strategistChats[strategist] }),
  }));
  return <RaceStrategyProvider value={storyHost}>{children}</RaceStrategyProvider>;
}

function createStoryQueryClient() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  queryClient.setQueryData(["sessions", gameId], sessions);
  queryClient.setQueryData(["cars", gameId], [{ id: carId, name: "Porsche 911 GT3 R (992)" }]);
  queryClient.setQueryData(["tracks", gameId], [
    { id: trackId, name: "Circuit de Spa-Francorchamps" },
    { id: otherTrackId, name: "Autodromo Nazionale Monza" },
  ]);
  queryClient.setQueryData(["settings"], DEFAULT_DISPLAY_SETTINGS);
  return queryClient;
}

interface ScenarioArgs {
  plans: RacePlan[];
  hasEvidence: boolean;
  sessionId?: number;
  saveNeverResolves?: boolean;
  strategist?: StrategistVariant;
}

function Scenario({ plans, hasEvidence, sessionId: openSessionId, saveNeverResolves = false, strategist = "real" }: ScenarioArgs) {
  const [queryClient] = useState(createStoryQueryClient);
  const [router] = useState(() => {
    const Page: ComponentType = () => <RaceStrategiesPage gameId={gameId} sessionId={openSessionId} />;
    return createRouter({
      routeTree: createRootRoute({ component: Page }),
      history: createMemoryHistory({ initialEntries: ["/acc/strategy"] }),
    });
  });
  return (
    <GameStoryScope gameId={gameId}>
      <QueryClientProvider client={queryClient}>
        <RaceStrategyHostProvider>
          <StoryHost plans={plans} hasEvidence={hasEvidence} saveNeverResolves={saveNeverResolves} strategist={strategist}>
            <div className="h-screen overflow-y-auto bg-app-bg p-4 text-app-text">
              <RouterProvider router={router} />
            </div>
          </StoryHost>
        </RaceStrategyHostProvider>
      </QueryClientProvider>
    </GameStoryScope>
  );
}

const meta: Meta<typeof Scenario> = {
  title: "Strategy/Race Strategies",
  component: Scenario,
  parameters: { layout: "fullscreen" },
};

export default meta;
type Story = StoryObj<typeof Scenario>;

/** Saved list: filter, duplicate, delete with confirmation, and open a plan to edit stints. */
export const SavedStrategies: Story = {
  args: { plans: sprintPlans(), hasEvidence: true },
};

/** Opened from a recorded session: generator prefilled from its car, track and measured rates. */
export const GenerateFromRecordedSession: Story = {
  args: { plans: sprintPlans(), hasEvidence: true, sessionId },
};

/** No usable evidence for the combo: Generate stays enabled and explains the problem inline. */
export const GenerateWithoutEvidence: Story = {
  args: { plans: [], hasEvidence: false, sessionId },
};

export const Empty: Story = {
  args: { plans: [], hasEvidence: true },
};

export const SavedStrategiesMobile: Story = {
  args: { plans: sprintPlans(), hasEvidence: true },
  parameters: { viewport: { defaultViewport: "iphone14" } },
};

const timedPlan = () => savedPlan("plan-timed", "Spa 60 minutes", "2026-12-08T10:00:00.000Z", [15, 30], {
  raceLength: { mode: "time", durationSeconds: 3600, averageLapSeconds: 120 },
});

async function openPlan(canvasElement: HTMLElement, name: string) {
  const canvas = within(canvasElement);
  const row = (await canvas.findByText(name)).closest("li");
  if (!row) throw new Error(`Saved plan row for ${name} not found`);
  await userEvent.click(within(row).getByRole("button", { name: "Edit" }));
  await canvas.findByTestId("race-strategy-planner");
  return canvas;
}

/** Planner with the plan name cleared: name-required error under the field and the field marked invalid. */
export const PlannerNameRequired: Story = {
  args: { plans: sprintPlans(), hasEvidence: true },
  play: async ({ canvasElement }) => {
    const canvas = await openPlan(canvasElement, "Spa sprint, one stop");
    const name = await canvas.findByRole("textbox", { name: "Plan name" });
    await userEvent.clear(name);
    await expect(await canvas.findByText("Enter a plan name.")).toBeVisible();
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect(canvas.getByRole("button", { name: "Save changes" })).toBeDisabled();
  },
};

/** Timed plan with an unparseable average lap: lap-time error shown and the field marked invalid. */
export const PlannerInvalidLapTime: Story = {
  args: { plans: [timedPlan(), ...sprintPlans()], hasEvidence: true },
  play: async ({ canvasElement }) => {
    const canvas = await openPlan(canvasElement, "Spa 60 minutes");
    const lap = await canvas.findByRole("textbox", { name: "Average lap" });
    await userEvent.clear(lap);
    await userEvent.type(lap, "fast");
    await expect(await canvas.findByText("Enter a lap time like 1:32.500.")).toBeVisible();
    await expect(lap).toHaveAttribute("aria-invalid", "true");
  },
};

/** Total laps set to text that is not a whole number: field-level range error and invalid marker. */
export const PlannerInvalidTotalLaps: Story = {
  args: { plans: sprintPlans(), hasEvidence: true },
  play: async ({ canvasElement }) => {
    const canvas = await openPlan(canvasElement, "Spa sprint, one stop");
    const total = await canvas.findByRole("textbox", { name: "Total laps" });
    await userEvent.clear(total);
    await userEvent.type(total, "abc");
    await expect(await canvas.findByText("Total laps must be a whole number from 1 to 10,000.")).toBeVisible();
    await expect(total).toHaveAttribute("aria-invalid", "true");
  },
};

/** Save request that never completes: the save button shows its loading label, is disabled, and the fields lock. */
export const PlannerSavePending: Story = {
  args: { plans: sprintPlans(), hasEvidence: true, saveNeverResolves: true },
  play: async ({ canvasElement }) => {
    const canvas = await openPlan(canvasElement, "Spa sprint, one stop");
    const name = await canvas.findByRole("textbox", { name: "Plan name" });
    await userEvent.type(name, " v2");
    await userEvent.click(canvas.getByRole("button", { name: "Save changes" }));
    const saving = await canvas.findByRole("button", { name: "Loading..." });
    await expect(saving).toBeDisabled();
    await expect(name).toBeDisabled();
  },
};

/** Strategist sidebar before any message: shows the empty-state prompt. */
export const StrategistEmpty: Story = {
  args: { plans: sprintPlans(), hasEvidence: true, strategist: "empty" },
  play: async ({ canvasElement }) => {
    const canvas = await openPlan(canvasElement, "Spa sprint, one stop");
    await expect(await canvas.findByText(/Ask about stops, fuel or tires/)).toBeVisible();
  },
};

/** Strategist conversation: history check, simulation, applied edit, stale edit, failed edit and a running call. */
export const StrategistConversation: Story = {
  args: { plans: sprintPlans(), hasEvidence: true, strategist: "conversation" },
  play: async ({ canvasElement }) => {
    const canvas = await openPlan(canvasElement, "Spa sprint, one stop");
    await expect(await canvas.findByText("Checked your stint history.")).toBeVisible();
    await expect(await canvas.findByText("Simulated 2 stops over 38 laps.")).toBeVisible();
    await expect(await canvas.findByText(/Not done: Stint 2 cannot start/)).toBeVisible();
    await expect(await canvas.findByText("Working…")).toBeVisible();
    await waitFor(async () => {
      const edits = await canvas.findAllByTestId("strategist-edit");
      await expect(edits.map((edit) => edit.getAttribute("data-status"))).toEqual(["applied", "stale"]);
    });
    await expect(await canvas.findByText("Not applied: the plan changed after this was suggested.")).toBeVisible();
  },
};

/** Strategist conversation with the planner on a phone-sized viewport. */
export const StrategistConversationMobile: Story = {
  args: { plans: sprintPlans(), hasEvidence: true, strategist: "conversation" },
  parameters: { viewport: { defaultViewport: "iphone14" } },
  play: StrategistConversation.play,
};
