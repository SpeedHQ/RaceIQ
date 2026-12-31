import type { Meta, StoryObj } from "@storybook/react";
import type { ComponentType } from "react";
import { createUIMessageStream, createUIMessageStreamResponse, type UIMessage } from "ai";
import { Hono } from "hono";
import { useState } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { GameId } from "@raceiq/shared/games/ids";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import type { MetricRate, StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { RacePlan, RacePlanBaseline, RacePlanGeneration, RacePlanInput, SetActiveRacePlanInput } from "@raceiq/shared/racing/strategy/race-plan";
import { RaceStrategiesPage } from "@raceiq/race-strategy/ui";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { GameStoryScope } from "./GameStoryScope";
import { racePlanSummary } from "@raceiq/shared/test-support/race-plan-summary";
import { emptyPaceEvidence } from "./race-strategy-fixtures";
import { useStoryApi } from "./story-api";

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

function planFromInput(input: RacePlanInput, id: string, createdAt: string): RacePlan {
  const now = new Date().toISOString();
  return {
    ...input, id, createdAt, updatedAt: now,
    stints: input.stints.map((stint) => ({ ...stint, evidence: stint.sourceStintId === evidence.id ? evidence : null })),
  };
}

const strategistHistory: UIMessage[] = [
  { id: "driver-1", role: "user", parts: [{ type: "text", text: "How many stops do I need for 38 laps?" }] },
  { id: "strategist-1", role: "assistant", parts: [
    { type: "tool-list_stint_history", toolCallId: "call-history", state: "output-available", input: {}, output: { ok: true, stints: [] } },
    { type: "tool-simulate_plan", toolCallId: "call-sim", state: "output-available", input: {}, output: { ok: true, label: "Two stops", stops: 2, totalLaps: 38 } },
    { type: "text", text: "Two stops fit your fuel and tire wear. I can add a note so the pit crew sees it." },
  ] },
];

/** One strategist turn against the open draft: an applied edit, a stale edit, a failed edit and a call that keeps running. */
function strategistTurn(draftRevision: number) {
  const stream = createUIMessageStream({
    execute: async ({ writer }) => {
      const call = (toolCallId: string, toolName: string, output: unknown) => {
        writer.write({ type: "tool-input-available", toolCallId, toolName, input: {} });
        writer.write({ type: "tool-output-available", toolCallId, output });
      };
      call("call-edit", "update_plan_draft", { ok: true, editId: "edit-applied", baseRevision: draftRevision, summary: "Added a pit note", changes: [{ path: "notes", from: "", to: "Box on lap 20 and 38." }], baselines: [] });
      call("call-stale", "update_plan_draft", { ok: true, editId: "edit-stale", baseRevision: draftRevision - 1, summary: "Switched the plan to wet weather", changes: [{ path: "weather", from: "any", to: "wet" }], baselines: [] });
      call("call-failed", "update_plan_draft", { ok: false, message: "Stint 2 cannot start with more fuel than the tank holds." });
      writer.write({ type: "text-start", id: "reply" });
      writer.write({ type: "text-delta", id: "reply", delta: "That last change did not fit the tank. Want me to shorten stint 2?" });
      writer.write({ type: "text-end", id: "reply" });
      writer.write({ type: "tool-input-available", toolCallId: "call-running", toolName: "simulate_plan", input: {} });
      await new Promise<never>(() => {});
    },
  });
  return createUIMessageStreamResponse({ stream });
}

interface StrategyApiOptions { plans: RacePlan[]; hasEvidence: boolean; saveNeverResolves: boolean; conversation: boolean }

function generationEvidence(ready: boolean) {
  return ready
    ? {
        baseline,
        readiness: { sessionsConsidered: 1, stintsConsidered: 1, completedLaps: 12, fuelLaps: 12, tireLaps: 12, paceLaps: 10, liveStintIncluded: false, exclusions: [], missing: [] },
      }
    : {
        baseline: null,
        readiness: { sessionsConsidered: 0, stintsConsidered: 0, completedLaps: 0, fuelLaps: 0, tireLaps: 0, paceLaps: 0, liveStintIncluded: false, exclusions: [], missing: ["laps", "fuel", "tires", "pace"] },
      };
}

/** Stateful in-memory API so saving, duplicating, deleting and pinning work inside the story. */
function createStrategyApi({ plans: initialPlans, hasEvidence, saveNeverResolves, conversation }: StrategyApiOptions) {
  const plans = new Map(initialPlans.map((plan) => [plan.id, plan]));
  const active = new Set<string>();
  const missing = { error: "Race plan not found" };
  let next = 1;
  const createdAtOf = (id?: string) => (id ? plans.get(id)?.createdAt : undefined) ?? new Date().toISOString();
  const store = async (input: RacePlanInput, id?: string) => {
    if (saveNeverResolves) await new Promise<never>(() => {});
    const plan = planFromInput(input, id ?? `storybook-plan-${next++}`, createdAtOf(id));
    plans.set(plan.id, plan);
    return plan;
  };
  const unpin = (car: string, track: string) => {
    for (const [id, plan] of plans) {
      if (plan.carId === car && plan.trackId === track) active.delete(id);
    }
  };
  return new Hono()
    .get("/api/race-plans/generation-evidence", (c) => {
      const ready = hasEvidence && c.req.query("carId") === carId && c.req.query("trackId") === trackId;
      return c.json(generationEvidence(ready));
    })
    .post("/api/race-plans/optimize", (c) => c.json({ plans: [], forecastSource: "none" }))
    .get("/api/race-strategy/pace-evidence", (c) => c.json(emptyPaceEvidence))
    .get("/api/race-strategy/snapshot", (c) => c.json({ error: "Storybook snapshot fixture unavailable" }, 503))
    .get("/api/race-plans", (c) => c.json({ plans: [...plans.values()] }))
    .post("/api/race-plans", async (c) => c.json(await store(await c.req.json<RacePlanInput>())))
    .get("/api/race-plans/summaries", (c) => c.json({ plans: [...plans.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(racePlanSummary) }))
    .get("/api/race-plans/active", (c) => c.json({ plans: [...active].flatMap((id) => plans.get(id) ?? []) }))
    .put("/api/race-plans/active", async (c) => {
      const { carId: car, trackId: track, planId } = await c.req.json<SetActiveRacePlanInput>();
      unpin(car, track);
      if (planId) active.add(planId);
      return c.json({ plan: planId ? plans.get(planId) ?? null : null });
    })
    .get("/api/race-plans/drafts/:draftId/chat", (c) => c.json({ messages: [] }))
    .get("/api/race-plans/:id", (c) => {
      const plan = plans.get(c.req.param("id"));
      return plan ? c.json(plan) : c.json(missing, 503);
    })
    .put("/api/race-plans/:id", async (c) => c.json(await store(await c.req.json<RacePlanInput>(), c.req.param("id"))))
    .delete("/api/race-plans/:id", (c) => {
      plans.delete(c.req.param("id"));
      active.delete(c.req.param("id"));
      return c.json({ deleted: true });
    })
    .post("/api/race-plans/:id/adopt-recalculated", (c) => c.json(null, 409))
    .post("/api/race-plans/:id/keep", (c) => c.json(null, 409))
    .post("/api/race-plans/:id/recalculate", async (c) => {
      const plan = plans.get(c.req.param("id"));
      if (!plan) return c.json(missing, 503);
      const { generation } = await c.req.json<{ generation: RacePlanGeneration }>();
      const { id: _id, createdAt: _created, updatedAt: _updated, ...input } = plan;
      return c.json({ draft: { ...input, generation, stints: plan.stints.map(({ evidence: _evidence, baseline: _baseline, ...stint }) => stint) }, sources: [evidence] });
    })
    .get("/api/race-plans/:id/chat", (c) => c.json({ messages: conversation ? strategistHistory : [] }))
    .post("/api/race-plans/:id/chat", async (c) => strategistTurn((await c.req.json<{ draftRevision: number }>()).draftRevision))
    .post("/api/race-plans/:id/chat/adopt", (c) => c.json({ adopted: false }))
    .get("/api/sessions/:id/race-strategy", (c) => c.json({ strategy: null }))
    .get("/api/sessions/:id/race-plan-execution", (c) => c.json(null))
    .get("/api/sessions/:id/stints", (c) => c.json({ stints: [evidence] }))
    .get("/api/sessions/:id/stint-lap-metrics", (c) => c.json({ laps: [] }))
    .get("/api/sessions/:id/pit-estimates", (c) => c.json({ estimates: [], nextCursor: null }))
    .delete("/api/sessions/:id/pit-estimates", (c) => c.json({ cleared: 0 }))
    .get("/api/sessions/:id/strategy-baseline", (c) => c.json({ baseline: null }))
    .get("/api/events", (c) => c.json([]));
}

function createStoryQueryClient(conversation: boolean) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  queryClient.setQueryData(["sessions", gameId], sessions);
  queryClient.setQueryData(["cars", gameId], [{ id: carId, name: "Porsche 911 GT3 R (992)" }]);
  queryClient.setQueryData(["tracks", gameId], [
    { id: trackId, name: "Circuit de Spa-Francorchamps" },
    { id: otherTrackId, name: "Autodromo Nazionale Monza" },
  ]);
  queryClient.setQueryData(["settings"], conversation
    ? { ...DEFAULT_DISPLAY_SETTINGS, chatProvider: "openai", chatModel: "gpt-5", openaiApiKeySet: true }
    : DEFAULT_DISPLAY_SETTINGS);
  return queryClient;
}

interface ScenarioArgs {
  plans: RacePlan[];
  hasEvidence: boolean;
  sessionId?: number;
  saveNeverResolves?: boolean;
  conversation?: boolean;
}

function Scenario({ plans, hasEvidence, sessionId: openSessionId, saveNeverResolves = false, conversation = false }: ScenarioArgs) {
  useStoryApi(() => createStrategyApi({ plans, hasEvidence, saveNeverResolves, conversation }));
  const [queryClient] = useState(() => createStoryQueryClient(conversation));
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
        <div className="h-screen overflow-y-auto bg-app-bg p-4 text-app-text">
          <RouterProvider router={router} />
        </div>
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
  args: { plans: sprintPlans(), hasEvidence: true },
  play: async ({ canvasElement }) => {
    const canvas = await openPlan(canvasElement, "Spa sprint, one stop");
    await expect(await canvas.findByText(/Ask about stops, fuel or tires/)).toBeVisible();
  },
};

/** Strategist conversation: history check, simulation, applied edit, stale edit, failed edit and a running call. */
export const StrategistConversation: Story = {
  args: { plans: sprintPlans(), hasEvidence: true, conversation: true },
  play: async ({ canvasElement }) => {
    const canvas = await openPlan(canvasElement, "Spa sprint, one stop");
    await expect(await canvas.findByText("Checked your stint history.")).toBeVisible();
    await expect(await canvas.findByText("Simulated 2 stops over 38 laps.")).toBeVisible();
    await userEvent.type(await canvas.findByRole("textbox", { name: "Message input" }), "Add a pit note, then make the race wet.{enter}");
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
  args: { plans: sprintPlans(), hasEvidence: true, conversation: true },
  parameters: { viewport: { defaultViewport: "iphone14" } },
  play: StrategistConversation.play,
};
