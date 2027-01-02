import { createTool } from "@mastra/core/tools";
import type { ToolSet } from "@mastra/core/tools";
import { z } from "zod";
import { resolveScopedLap } from "@raceiq/assistant/mastra/tools/lap-scope";
import { createSetupIssuesTool } from "@raceiq/assistant/mastra/tools/setup-issues";
import { appendSessionNote } from "@raceiq/backend-core/db/session-queries";
import type { EngineerLapInfo } from "@raceiq/backend-core/live-strategy/engineer-queries";
import { listEvents } from "@raceiq/event-pipeline";
import { getRaceStrategySnapshot, loadPlanEvidence, type PlanEvidenceLoader } from "@raceiq/race-strategy-core/server";
import { raceLap } from "@raceiq/shared/racing/live/race-time-left";
import { QUICK_PLAN_DEFAULTS } from "@raceiq/shared/racing/strategy/auto-race-plan";
import { toStrategyEvent, type RankedPlan } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { loadLapsAggregate } from "../../experiments/lap-evidence/load";
import { liveSessionLaps } from "../../runtime/race-engineer-laps";
import { currentLapInfo } from "../../runtime/race-engineer-queries";
import { createCompareLapsTool, createLapConsistencyTool } from "./lap-comparison";
import { listStintHistoryTool, RACE_STRATEGIST_TURN_KEY, simulatePlanTool, stintViews, type RaceStrategistTurn } from "./race-strategist";

const MAX_OPTIONS = 3;
const MAX_EVENTS = 10;

type Tool = ToolSet[string];
type InfoReader = () => Promise<EngineerLapInfo | null>;

const notReady = (message: string) => ({ ok: false as const, message });

/** The plan the strategy tools start from: the whole race, with nothing chosen by the driver yet. */
async function liveTurn(info: EngineerLapInfo, totalLaps: number, loadEvidence: PlanEvidenceLoader): Promise<RaceStrategistTurn> {
  const { gameId, carId, trackId, fuelCapacity } = info;
  const baseline = await loadEvidence({ gameId, carId, trackId, weather: "any" });
  const isShare = baseline?.fuelUnit === "tankFraction";
  return {
    revision: 0,
    simulations: new Map(),
    loadEvidence: async () => baseline,
    draft: {
      name: "", gameId, carId, trackId, pi: baseline?.pi ?? null, totalLaps, fuelUnit: baseline?.fuelUnit ?? "L", notes: "", stints: [],
      generation: isShare || fuelCapacity !== null ? {
        fuelCapacity: isShare ? 1 : fuelCapacity!,
        fuelReserve: QUICK_PLAN_DEFAULTS.fuelReserve,
        energyReserveFraction: QUICK_PLAN_DEFAULTS.energyReservePercent / 100,
        safetyMarginFraction: QUICK_PLAN_DEFAULTS.safetyMarginPercent / 100,
      } : null,
    },
  };
}

/** Runs a planner tool on the live race instead of a draft from the planner page. */
function onLiveRace(tool: Tool, description: string, needsLength: boolean, readInfo: InfoReader, loadEvidence: PlanEvidenceLoader): Tool {
  return createTool({
    id: tool.id!,
    description,
    inputSchema: tool.inputSchema as z.ZodType,
    execute: async (input, context) => {
      const info = await readInfo();
      if (!info) return notReady("There is no live session.");
      if (needsLength && info.totalLaps === null) return notReady("The race length is not known yet.");
      context.requestContext!.set(RACE_STRATEGIST_TURN_KEY, await liveTurn(info, info.totalLaps ?? 1, loadEvidence));
      return tool.execute!(input as never, context as never);
    },
  }) as Tool;
}

const planView = ({ label, tags, stints, deltaSeconds, stopWindows }: RankedPlan) => ({ label, tags, deltaSeconds, stopWindows, stints: stintViews(stints) });

function raceStrategyTool(readInfo: InfoReader) {
  return createTool({
    id: "get_race_strategy",
    description: "The active pit strategy of this race: planned stints, stops made and still to make, suggested box lap, up to 3 alternative plans, stop limits, tire wear, damage cost and recent strategy changes.",
    inputSchema: z.object({}),
    execute: async () => {
      const info = await readInfo();
      if (!info) return notReady("There is no live session.");
      const [snapshot, events] = await Promise.all([getRaceStrategySnapshot(info.sessionId), listEvents({ sessionId: info.sessionId, source: "race-strategy" })]);
      const { lap, current, plan, execution, options, limits, pitStops, damage, autoPlan } = snapshot;
      return {
        ok: true as const, lap, current, limits, pitStops, damage, autoPlan,
        plan: plan && { totalLaps: plan.totalLaps, stints: stintViews(plan.stints) },
        remainingStopLaps: execution?.remainingStopLaps ?? null,
        boxSuggestion: execution?.boxSuggestion ?? null,
        recalculated: execution?.recalculated ? planView(execution.recalculated) : null,
        options: options.slice(0, MAX_OPTIONS).map(planView),
        events: events.slice(-MAX_EVENTS).map(toStrategyEvent),
      };
    },
  });
}

function saveNoteTool(readInfo: InfoReader) {
  return createTool({
    id: "save_note",
    description: "Adds one line to the notes of this session, for the driver to read later. Only when the driver asks to note, remember or write something down. Never changes or removes a note.",
    inputSchema: z.object({ note: z.string().trim().min(1).max(500).describe("What the driver wants noted, in their words and language") }),
    execute: async ({ note }) => {
      const info = await readInfo();
      if (!info) return notReady("There is no live session.");
      const lap = raceLap({ gameId: info.gameId, LapNumber: info.currentLap.lap });
      const saved = await appendSessionNote(info.sessionId, `Lap ${lap}: ${note}`);
      return saved ? { ok: true as const, lap } : notReady("The session is not saved yet, so the note was not written.");
    },
  });
}

function isReadable(context: { get(key: string): unknown } | undefined, lapId: number): boolean {
  try {
    return resolveScopedLap(context, lapId) === lapId;
  } catch {
    return false;
  }
}

export function createLiveEngineerTools(readInfo: InfoReader = currentLapInfo, loadEvidence: PlanEvidenceLoader = loadPlanEvidence) {
  return {
    get_race_strategy: raceStrategyTool(readInfo),
    simulate_plan: onLiveRace(simulatePlanTool as Tool, "What-if for pit strategy: stints and stops for this whole race from its start, with another tank limit, fuel reserve, safety margin or race length. It does not start from the fuel and tires now. Changes nothing.", true, readInfo, loadEvidence),
    list_stint_history: onLiveRace(listStintHistoryTool as Tool, "Measured fuel use, tire wear and pace of recent stints with this car on this track, over every session.", false, readInfo, loadEvidence),
    get_setup_issues: createSetupIssuesTool(liveSessionLaps),
    compare_lap_consistency: createLapConsistencyTool((context) => loadLapsAggregate(liveSessionLaps(context))),
    compare_laps: createCompareLapsTool(isReadable),
    save_note: saveNoteTool(readInfo),
  };
}
