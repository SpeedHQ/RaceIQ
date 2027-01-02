import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import {
  ENGINEER_DATA_MAX_VALUES,
  ENGINEER_TRACE_MAX_CHANNELS,
  type EngineerBrief,
  type EngineerLapRecords,
  type EngineerQueryPort,
  type EngineerToolArgs,
  type EngineerToolData,
  type EngineerToolName,
  type EngineerToolResult,
} from "@raceiq/shared/racing/live/engineer-questions";

export const ENGINEER_TURN_KEY = "raceiq.live-race-engineer-turn";

export interface EngineerSavedLap {
  lapId: number;
  lap: number;
  timeS: number;
  valid: boolean;
}

export type EngineerBestLaps = Pick<EngineerLapRecords, "bestValid" | "fastest">;

export interface EngineerTurn {
  port: EngineerQueryPort;
  brief: EngineerBrief;
  /** Everything asked and said this session, oldest first. */
  sessionLog: readonly string[];
  /** Saved laps of this session that the lap tools may read, oldest first. */
  sessionLaps?: readonly EngineerSavedLap[];
  /** Best laps with this car on this track over every session; null when they could not be read. */
  allTimeBest?: EngineerBestLaps | null;
  lastDiscussedCarId: string | null;
  /** Locale code the answer is written in. */
  language: string;
}

type TurnContext = { get(key: string): unknown };

export function engineerTurn(requestContext: TurnContext | undefined): EngineerTurn | undefined {
  return requestContext?.get(ENGINEER_TURN_KEY) as EngineerTurn | undefined;
}

function clockTime(valueS: number): string {
  const tenths = Math.round(valueS * 10);
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
}

/** Writes longer times as minutes:seconds, because models convert seconds wrongly, and as exact as they are said. */
export function withClockTimes(this: unknown, key: string, value: unknown): unknown {
  const isSeconds = key.endsWith("S") || (key === "value" && (this as { unit?: unknown }).unit === "s");
  return typeof value === "number" && value >= 60 && isSeconds ? clockTime(value) : value;
}

async function askEngineer<Name extends EngineerToolName>(tool: Name, args: EngineerToolArgs[Name], requestContext: TurnContext | undefined): Promise<unknown> {
  return JSON.parse(JSON.stringify(await queryEngineer(tool, args, requestContext), withClockTimes));
}

export async function queryEngineer<Name extends EngineerToolName>(
  tool: Name,
  args: EngineerToolArgs[Name],
  requestContext: TurnContext | undefined,
): Promise<EngineerToolResult<EngineerToolData[Name]>> {
  const turn = engineerTurn(requestContext);
  if (!turn) return { status: "unavailable", reason: "No live session." };
  return turn.port.query(tool, args, { lastDiscussedCarId: turn.lastDiscussedCarId });
}

const target = z.string().min(1).max(80);
const section = z.string().min(1).max(80).describe("Corner name, turn number, sector or last-corner").optional();
const lapNumber = z.int().min(0);

export const raceEngineerLiveTools = {
  get_race_status: createTool({
    id: "get_race_status",
    description: "Player's position, lap, race length, time left, flags, pit state and, when known, tyre compound and stops made.",
    inputSchema: z.object({}),
    execute: async (_input, context) => askEngineer("get_race_status", {}, context?.requestContext),
  }),
  get_gaps: createTool({
    id: "get_gaps",
    description: "One rival: car number, gap, whether it is closing, laps to catch, and that car's lap times, incidents, pit state, tyres, virtual energy left, penalty and, when known, stops made.",
    inputSchema: z.object({
      target: target.default("next").describe("next (one place ahead in class), behind, leader, last-discussed, a driver name, a position number, or a car number as car 13"),
    }),
    execute: async (input, context) => askEngineer("get_gaps", { target: input.target ?? "next" }, context?.requestContext),
  }),
  get_pace: createTool({
    id: "get_pace",
    description: "Player's own recent, best and average lap times and sector times.",
    inputSchema: z.object({}),
    execute: async (_input, context) => askEngineer("get_pace", {}, context?.requestContext),
  }),
  get_section_time: createTool({
    id: "get_section_time",
    description: "Where the player loses or gains time: one corner or sector, or without a section the 3 biggest losses, with braking and throttle differences.",
    inputSchema: z.object({ section, reference: z.enum(["session-best", "all-time-best"]).default("session-best") }),
    execute: async (input, context) => askEngineer("get_section_time", { ...input, reference: input.reference ?? "session-best" }, context?.requestContext),
  }),
  compare_section: createTool({
    id: "compare_section",
    description: "Player against one rival, corner by corner: section times and lowest speeds of both. One corner, or without a section the 3 where the player loses most.",
    inputSchema: z.object({
      target: target.default("next").describe("Same values as get_gaps"),
      section,
      lap: z.enum(["last", "best"]).default("last").describe("Which lap of each car this session"),
    }),
    execute: async (input, context) => askEngineer("compare_section", { ...input, target: input.target ?? "next", lap: input.lap ?? "last" }, context?.requestContext),
  }),
  get_fuel_strategy: createTool({
    id: "get_fuel_strategy",
    description: "Fuel left, use per lap, laps of fuel left, whether the fuel lasts to the finish, estimated laps to the finish in a timed race, and the next planned stop.",
    inputSchema: z.object({}),
    execute: async (_input, context) => askEngineer("get_fuel_strategy", {}, context?.requestContext),
  }),
  get_lap_records: createTool({
    id: "get_lap_records",
    description: "The driver's own lap times with this car on this track over every session: all-time best valid lap, fastest lap, each session's best and laps, and their best lap on this track in every other car.",
    inputSchema: z.object({}),
    execute: async (_input, context) => askEngineer("get_lap_records", {}, context?.requestContext),
  }),
  get_rivals: createTool({
    id: "get_rivals",
    description: "Every other car, nearest first: car number, name, position, ahead or behind, gap, last and best lap, pit state, virtual energy left, incidents and track cuts.",
    inputSchema: z.object({}),
    execute: async (_input, context) => askEngineer("get_rivals", {}, context?.requestContext),
  }),
  get_car_dynamics: createTool({
    id: "get_car_dynamics",
    description: "How the car handles in corners: understeer, oversteer, front and rear tire scrub (slip angle), grip, lockups, wheelspin and suspension by corner phase. Without a section it returns the worst corners. Use it for any question about balance, handling, tire scrub or the driver's own driving.",
    inputSchema: z.object({ section, laps: z.enum(["current", "last", "recent"]).default("recent").describe("recent covers the last 5 full laps, including laps invalid for track limits") }),
    execute: async (input, context) => askEngineer("get_car_dynamics", { ...input, laps: input.laps ?? "recent" }, context?.requestContext),
  }),
  get_lap_trace: createTool({
    id: "get_lap_trace",
    description: "How named channels, such as speed or brake, changed through one lap or corner of this session.",
    inputSchema: z.object({
      lap: z.union([z.literal("current"), lapNumber]).describe("current or a lap number"),
      section,
      channels: z.array(z.string().min(1).max(80)).min(1).max(ENGINEER_TRACE_MAX_CHANNELS).describe("Channel names or search terms"),
    }),
    execute: async (input, context) => askEngineer("get_lap_trace", input, context?.requestContext),
  }),
  get_session_data: createTool({
    id: "get_session_data",
    description: "Any other value right now, for the player or a rival: tyres, brakes, damage, weather, car setup, penalties. Use when no other tool fits.",
    inputSchema: z.object({
      topics: z.array(z.string().min(1).max(80)).max(3).describe("Groups such as engine or tires").optional(),
      channels: z.array(z.string().min(1).max(80)).max(ENGINEER_DATA_MAX_VALUES).describe("Exact names").optional(),
      search: z.string().min(1).max(80).describe("Words to find, such as brake bias").optional(),
      target: target.describe("Car; leave out for the player").optional(),
    }),
    execute: async (input, context) => askEngineer("get_session_data", input, context?.requestContext),
  }),
  get_session_history: createTool({
    id: "get_session_history",
    description: "What already happened, lap by lap: past laps, stints, position changes or race events, for the player or a rival.",
    inputSchema: z.object({
      kind: z.enum(["laps", "stints", "positions", "events"]),
      target: target.describe("Car; leave out for the player").optional(),
      fromLap: lapNumber.optional(),
      toLap: lapNumber.optional(),
    }),
    execute: async (input, context) => askEngineer("get_session_history", input, context?.requestContext),
  }),
} satisfies Record<EngineerToolName, unknown>;
