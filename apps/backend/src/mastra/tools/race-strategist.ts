import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { listEvents } from "@raceiq/event-pipeline";
import { toStrategyEvent } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { applyDraftOps, DraftOpSchema, type DraftSimulation } from "@raceiq/race-strategy-core/contracts";
import { getRaceStrategySnapshot, planningRates, simulateRacePlan, type PlanEvidenceLoader } from "@raceiq/race-strategy-core/server";
import type { RacePlanBaseline, RacePlanGeneration, RacePlanInput, RacePlanStintInput } from "@raceiq/shared/racing/strategy/race-plan";

/**
 * Per-turn strategist state. `draft` starts as the planner's posted draft and
 * advances with each applied edit so later tool calls in the turn chain onto it.
 * Simulations live only for the turn, so a simulationId cannot outlive its evidence.
 */
export interface RaceStrategistTurn {
  draft: RacePlanInput;
  revision: number;
  simulations: Map<string, DraftSimulation>;
  loadEvidence: PlanEvidenceLoader;
}

export const RACE_STRATEGIST_TURN_KEY = "raceiq.raceStrategistTurn";

function readTurn(requestContext: { get(key: string): unknown } | undefined): RaceStrategistTurn {
  const turn = requestContext?.get(RACE_STRATEGIST_TURN_KEY) as RaceStrategistTurn | undefined;
  if (!turn) throw new Error("Race strategist tools need the planner draft in the request context");
  return turn;
}

export function stintViews(stints: readonly RacePlanStintInput[]) {
  return stints.map((stint, index) => {
    const startLap = (stints[index - 1]?.endLap ?? 0) + 1;
    return { stint: index + 1, startLap, endLap: stint.endLap, laps: stint.endLap - startLap + 1, startFuel: stint.startFuel, compounds: stint.compounds, changeTires: index > 0 && stint.changeTires !== false };
  });
}

function simulationView(id: string, label: string | undefined, simulation: DraftSimulation) {
  return {
    ok: true as const,
    simulationId: id,
    label: label ?? null,
    totalLaps: simulation.totalLaps,
    generation: simulation.generation,
    stops: simulation.stints.length - 1,
    stints: stintViews(simulation.stints),
    rates: planningRates(simulation.baseline, simulation.generation.safetyMarginFraction),
  };
}

const generationInput = z.object({
  fuelCapacity: z.number().positive().optional().describe("Tank capacity in the plan's fuel unit; defaults to the draft's."),
  fuelReserve: z.number().nonnegative().optional().describe("Fuel kept in reserve at each stop."),
  energyReserveFraction: z.number().min(0).lt(1).optional().describe("Energy reserve fraction for games with virtual energy."),
  safetyMarginFraction: z.number().min(0).max(0.5).optional().describe("Extra margin on measured per-lap usage, 0 to 0.5."),
}).strict();

export const simulatePlanTool = createTool({
  id: "simulate_plan",
  description: "Run the deterministic stint generator for the current draft with changed inputs. Read-only: the plan is not changed. Returns a simulationId usable with update_plan_draft's applySimulation in this turn.",
  inputSchema: z.object({
    generation: generationInput.default({}),
    totalLaps: z.number().int().min(1).max(10_000).optional().describe("Lap-count races only: simulate a different race length."),
    label: z.string().max(80).optional().describe("Short name for this scenario, e.g. \"lower reserve\"."),
  }).strict(),
  execute: async (input, context) => {
    const turn = readTurn(context?.requestContext);
    const generation = { ...turn.draft.generation, ...input.generation } as RacePlanGeneration;
    const result = await simulateRacePlan(turn.draft, generation, input.totalLaps, turn.loadEvidence);
    if (!result.ok) return result;
    const id = `sim-${turn.simulations.size + 1}`;
    turn.simulations.set(id, result);
    return simulationView(id, input.label, result);
  },
});

export const listStintHistoryTool = createTool({
  id: "list_stint_history",
  description: "List the recent completed stints this car, track and weather plan is based on, with measured fuel, tire wear and pace.",
  inputSchema: z.object({ limit: z.number().int().min(1).max(20).default(10) }).strict(),
  execute: async (input, context) => {
    const turn = readTurn(context?.requestContext);
    const baseline = await turn.loadEvidence(turn.draft);
    if (!baseline) return { ok: false as const, reason: "evidence-unavailable" as const, message: "No completed stints with measured fuel, tire wear and pace for this car, track and weather" };
    return {
      ok: true as const,
      stints: baseline.sources.slice(0, input.limit).map((source) => ({
        sessionId: source.sessionId,
        laps: source.completedLaps,
        averageLapSeconds: source.averageLapSeconds,
        fuelPerLap: source.fuel.value,
        tireWearPerLap: source.tires.map((tire) => tire.value),
        compounds: source.compounds,
      })),
    };
  },
});

const updatePlanDraftTool = createTool({
  id: "update_plan_draft",
  description:
    "Edit the driver's UNSAVED planner draft. Ops apply in order and all-or-nothing. Never saves; the driver reviews and saves. " +
    "Ops: applySimulation{simulationId}, setGeneration{generation, regenerate?=true}, setTotalLaps{totalLaps} (lap races), " +
    "setDuration{durationSeconds, averageLapSeconds?} (timed races), setWeather{weather}, " +
    "setStint{index (0-based), endLap?, startFuel?, compounds?, changeTires?}, insertStop{atLap}, removeStop{stopIndex (1-based)}, setNotes{notes}.",
  inputSchema: z.object({
    ops: z.array(DraftOpSchema).min(1).max(20),
    summary: z.string().min(1).max(200).describe("One short sentence naming what changed."),
  }).strict(),
  execute: async (input, context) => {
    const turn = readTurn(context?.requestContext);
    const before = turn.draft;
    const result = await applyDraftOps(before, input.ops, {
      simulation: (id) => turn.simulations.get(id),
      regenerate: (draft, generation) => simulateRacePlan(draft, generation, undefined, turn.loadEvidence),
    });
    if (!result.ok) return result;
    const baseRevision = turn.revision;
    turn.draft = result.draft;
    turn.revision += 1;
    return {
      ok: true as const,
      editId: crypto.randomUUID(),
      baseRevision,
      summary: input.summary,
      before,
      draft: result.draft,
      changes: result.changes,
      baselines: result.baselines satisfies RacePlanBaseline[],
    };
  },
});

const getRaceStrategySnapshotTool = createTool({
  id: "get_race_strategy_snapshot",
  description: "Return the published race strategy snapshot for a session: plan, execution, options, limits, pit stops, pit-lane entries, damage and pace evidence, plus the durable strategy events (events). Read-only.",
  inputSchema: z.object({
    sessionId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  }).strict(),
  execute: async (input) => {
    const [snapshot, events] = await Promise.all([
      getRaceStrategySnapshot(input.sessionId),
      listEvents({ sessionId: input.sessionId, source: "race-strategy" }),
    ]);
    return { ...snapshot, events: events.map(toStrategyEvent) };
  },
});

export const raceStrategistTools = {
  get_race_strategy_snapshot: getRaceStrategySnapshotTool,
  simulate_plan: simulatePlanTool,
  list_stint_history: listStintHistoryTool,
  update_plan_draft: updatePlanDraftTool,
};
