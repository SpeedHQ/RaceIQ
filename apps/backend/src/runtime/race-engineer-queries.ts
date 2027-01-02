import { Effect } from "effect";
import { getLapMetaForProfileScope, getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import type { AllTimeBestLap } from "@raceiq/backend-core/live-strategy/engineer-all-time-best";
import {
  historyResult, isLapAsked, joinedLateNote,
  type EngineerLapInfo, type EngineerLiveTool, type EngineerPlan, type EngineerQueryContext,
  TRACK_LIMITS_NOTE,
  isCurrentRunLap, toGameLap,
} from "@raceiq/backend-core/live-strategy/engineer-queries";
import { lapRecords, otherCarRecords } from "@raceiq/backend-core/live-strategy/lap-records";
import { lapDetector } from "@raceiq/backend-core/telemetry/live-pipeline";
import { getRemoteLivePipeline } from "@raceiq/backend-core/telemetry/remote-live-pipeline";
import { resolveCarName } from "@raceiq/game-catalogs/racing/cars/resolve-name";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { raceLap } from "@raceiq/shared/racing/live/race-time-left";
import { upcomingStopLaps } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { getRacePlanExecution, getStrategyStints } from "@raceiq/race-strategy-core/server";
import { isDrivenPaceLap, isWholeLap } from "@raceiq/shared/racing/lap-classification";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { EngineerDynamics, EngineerLapRecords, EngineerLapTrace, EngineerQueryPort, EngineerSessionHistory, EngineerToolArgs, EngineerToolData, EngineerToolName, EngineerToolResult } from "@raceiq/shared/racing/live/engineer-questions";
import { isPartialLapReason } from "@raceiq/telemetry-core/processor/lap-policy";
import { engineerCalls, type EngineerCalls } from "../live-worker/engineer-calls";
import { queryAllTimeBestLap, queryCarDynamics, queryLapTrace, type EngineerLapSource } from "../worker-pool/jobs/engineer-lap-runner";

const RECENT_LAPS = 5;

let worker: EngineerCalls | null = null;
/** The running live worker; the pipeline of this thread answers without one. */
export function setEngineerWorker(calls: EngineerCalls | null): void { worker = calls; }

const liveCalls = (): EngineerCalls => worker && getRemoteLivePipeline()?.state.session ? worker : engineerCalls;

export const currentLapInfo = (): Promise<EngineerLapInfo | null> => liveCalls().engineerLapInfo();

/** The lap the driver sees, or null without a live session. */
export async function engineerCurrentLap(calls: Pick<EngineerCalls, "engineerLapInfo"> = liveCalls()): Promise<number | null> {
  const info = await calls.engineerLapInfo();
  return info && raceLap({ gameId: info.gameId, LapNumber: info.currentLap.lap });
}

const unavailable = (reason: string): { status: "unavailable"; reason: string } => ({ status: "unavailable", reason });
const NO_SESSION = unavailable("There is no live session.");

/** A failed database read must not look like a lost live session. */
export function readOr<Value>(what: string, read: () => Promise<Value>, fallback: Value): Promise<Value> {
  return Effect.runPromise(Effect.tryPromise(read).pipe(
    Effect.catch((error) => Effect.sync(() => {
      console.warn(`[RaceEngineer] The ${what} could not be read:`, error);
      return fallback;
    })),
  ));
}

async function activePlan(): Promise<EngineerPlan | null> {
  const sessionId = lapDetector.session?.sessionId;
  if (sessionId === undefined) return null;
  const execution = await getRacePlanExecution(sessionId);
  return execution && { sessionId, nextStopLap: upcomingStopLaps(execution)[0] ?? null };
}

/** Oldest first. Saved laps are ordered by id because a restart repeats lap numbers. */
async function savedLaps({ gameId, sessionId }: EngineerLapInfo): Promise<LapMeta[]> {
  return (await getSessionLaps(gameId, sessionId)).sort((a, b) => a.id - b.id);
}

type LiveSource = Extract<EngineerLapSource, { kind: "live" }>;

/** The last ended lap, until its published recording can be read. */
function endedLap({ snapshots: { closed }, trackId }: EngineerLapInfo, laps: readonly LapMeta[]): { source: LiveSource; saved: LapMeta | null } | null {
  if (!closed) return null;
  const newest = laps.at(-1);
  const saved = newest?.lapNumber === closed.lapNumber ? newest : null;
  return { source: { kind: "live", snapshot: closed, trackId, valid: saved !== null && isWholeLap(saved) }, saved };
}

function drivenLap({ snapshots: { active }, trackId, currentLap }: EngineerLapInfo): LiveSource | null {
  return active && active.writtenBytes > active.ownedByteOffset ? { kind: "live", snapshot: active, trackId, valid: currentLap.valid } : null;
}

const JUST_STARTED = "The current lap has only just started, so this is the lap before it.";

function withNote<Data>(result: EngineerToolResult<Data>, note: string | null): EngineerToolResult<Data> {
  return note !== null && result.status === "ok" ? { ...result, limitations: [...result.limitations, note] } : result;
}

async function lapTrace(info: EngineerLapInfo, { lap: asked, channels, section }: EngineerToolArgs["get_lap_trace"]): Promise<EngineerToolResult<EngineerLapTrace>> {
  const wanted = asked === "current" ? asked : asked + info.lapNumberOffset;
  const laps = await savedLaps(info);
  const ended = endedLap(info, laps);
  const trace = async (source: EngineerLapSource, lapId: number | null, note: string | null = null): Promise<EngineerToolResult<EngineerLapTrace>> => {
    const result = await queryLapTrace({ source, channels, ...(section === undefined ? {} : { section }) });
    if (result.status !== "ok") return result;
    return withNote({ ...result, asOfLap: result.asOfLap === null ? null : toGameLap(result.asOfLap, info.lapNumberOffset), data: { ...result.data, lap: toGameLap(result.data.lap, info.lapNumberOffset), ...(lapId !== null && { lapId }) } }, note);
  };
  const driven = drivenLap(info);
  if (wanted === "current") {
    if (driven) return trace(driven, null);
    return ended ? trace(ended.source, ended.saved?.id ?? null, JUST_STARTED) : unavailable("The current lap has no recording yet.");
  }
  if (ended?.source.snapshot.lapNumber === wanted) return trace(ended.source, ended.saved?.id ?? null);
  const saved = laps.findLast(({ lapNumber }) => lapNumber === wanted);
  if (saved) return trace({ kind: "saved", lapId: saved.id }, saved.id);
  return driven?.snapshot.lapNumber === wanted ? trace(driven, null) : unavailable(`Lap ${asked} is not recorded in this session.`);
}

async function dynamicsOf(info: EngineerLapInfo, sources: EngineerLapSource[], section: string | undefined): Promise<EngineerToolResult<EngineerDynamics>> {
  const result = await queryCarDynamics({ sources, ...(section === undefined ? {} : { section }) });
  if (result.status !== "ok") return result;
  const events = result.data.events.map((event) => ({ ...event, lap: toGameLap(event.lap, info.lapNumberOffset) }));
  return { ...result, asOfLap: result.asOfLap === null ? null : toGameLap(result.asOfLap, info.lapNumberOffset), data: { ...result.data, events } };
}

const sourceOf = (lap: LapMeta, ended: ReturnType<typeof endedLap>): EngineerLapSource => ended?.saved === lap ? ended.source : { kind: "saved", lapId: lap.id };

async function lastLapDynamics(info: EngineerLapInfo, laps: readonly LapMeta[], ended: ReturnType<typeof endedLap>, section: string | undefined): Promise<EngineerToolResult<EngineerDynamics>> {
  const isCurrentRun = (lapNumber: number): boolean => isCurrentRunLap(lapNumber, info.lapNumberOffset);
  if (ended && !ended.saved && isCurrentRun(ended.source.snapshot.lapNumber)) return dynamicsOf(info, [ended.source], section);
  const last = laps.findLast(({ lapNumber, invalidReason }) => !isPartialLapReason(invalidReason) && isCurrentRun(lapNumber));
  return last ? dynamicsOf(info, [sourceOf(last, ended)], section) : unavailable("No lap has been completed yet.");
}

async function carDynamics(info: EngineerLapInfo, { laps: wanted, section }: EngineerToolArgs["get_car_dynamics"]): Promise<EngineerToolResult<EngineerDynamics>> {
  const laps = await savedLaps(info);
  const ended = endedLap(info, laps);
  if (wanted === "current") {
    const driven = drivenLap(info);
    if (driven) return dynamicsOf(info, [driven], section);
    return ended ? withNote(await dynamicsOf(info, [ended.source], section), JUST_STARTED) : unavailable("The current lap has no recording yet.");
  }
  if (wanted === "last") return lastLapDynamics(info, laps, ended, section);
  const recent = laps.filter((lap) => isDrivenPaceLap(lap) && isCurrentRunLap(lap.lapNumber, info.lapNumberOffset)).slice(-RECENT_LAPS);
  if (recent.length === 0) return unavailable("No full lap has been completed yet.");
  return withNote(await dynamicsOf(info, recent.map((lap) => sourceOf(lap, ended)), section), recent.every(({ isValid }) => isValid) ? null : TRACK_LIMITS_NOTE);
}

async function lapRows(info: EngineerLapInfo, args: EngineerToolArgs["get_session_history"]): Promise<EngineerSessionHistory["rows"]> {
  const { lap, timeS, valid } = info.currentLap;
  const gameLap = ({ lapNumber }: LapMeta): number => toGameLap(lapNumber, info.lapNumberOffset);
  const rows: EngineerSessionHistory["rows"] = (await savedLaps(info)).filter((saved) => isCurrentRunLap(saved.lapNumber, info.lapNumberOffset) && isLapAsked(gameLap(saved), args)).map((saved) => ({
    lap: gameLap(saved), lapId: saved.id, recordedInFull: !isPartialLapReason(saved.invalidReason), timeS: saved.lapTime, valid: saved.isValid,
    classification: saved.classification, invalidReason: saved.invalidReason ?? null, tyreCompound: saved.tyreCompound ?? null,
    ...Object.fromEntries((saved.sectorTimes ?? []).map((time, index) => [`sector${index + 1}S`, time > 0 ? time : null])),
  }));
  if (isLapAsked(lap, args)) rows.push({ lap, lapId: null, stillDriving: true, timeS, valid });
  return rows;
}

async function stintRows({ sessionId, lapNumberOffset }: EngineerLapInfo, args: EngineerToolArgs["get_session_history"]): Promise<EngineerSessionHistory["rows"]> {
  const { fromLap = -Infinity, toLap = Infinity } = args;
  const gameLap = (lap: number | null): number | null => lap === null ? null : Math.max(1, toGameLap(lap, lapNumberOffset));
  return (await getStrategyStints(sessionId))
    .filter(({ lastLapNumber }) => lastLapNumber === null || isCurrentRunLap(lastLapNumber, lapNumberOffset))
    .filter(({ firstLapNumber, lastLapNumber }) => (gameLap(lastLapNumber) ?? Infinity) >= fromLap && (gameLap(firstLapNumber) ?? -Infinity) <= toLap)
    .map(({ ordinal, status, firstLapNumber, lastLapNumber, completedLaps, averageLapSeconds, fuel, compounds, boundary }) => ({
      stint: ordinal, status, firstLap: gameLap(firstLapNumber), lastLap: gameLap(lastLapNumber), laps: completedLaps, averageLapS: averageLapSeconds,
      fuelPerLap: fuel.value, fuelUnit: fuel.unit, tyreCompounds: [...new Set(compounds.filter((name) => name !== null))].join(", ") || null, startedBy: boundary.reason,
    }));
}

async function savedHistory(info: EngineerLapInfo, args: EngineerToolArgs["get_session_history"]): Promise<EngineerToolResult<EngineerSessionHistory>> {
  if (args.target?.trim()) return unavailable(`Only the player's own ${args.kind} are recorded. Positions and events cover other cars.`);
  const rows = await (args.kind === "laps" ? lapRows(info, args) : stintRows(info, args));
  if (rows.length === 0) return unavailable(`No ${args.kind} are recorded for that.`);
  return historyResult(args.kind, rows, info.currentLap.lap, joinedLateNote(info.recordingStart));
}

async function savedRecords({ gameId, carId, trackId, sessionId, currentLap }: EngineerLapInfo): Promise<EngineerToolResult<EngineerLapRecords>> {
  const onTrack = await getLapMetaForProfileScope(gameId, undefined, trackId);
  const records = lapRecords(onTrack.filter((lap) => lap.carId === carId), sessionId);
  const otherCars = otherCarRecords(onTrack, carId).map(({ carId: id, ...best }) => ({ car: tryGetGame(gameId)?.getCarName(id) ?? resolveCarName(id, gameId) ?? id, ...best }));
  if (records.fullLaps === 0 && otherCars.length === 0) return unavailable("No full lap on this track is recorded in any session.");
  const limitations = records.bestValid ? [] : ["No valid lap with this car on this track is recorded."];
  return { status: "ok", asOfLap: currentLap.lap, limitations, data: { ...records, otherCars } };
}

/** Reads the tools answered from recorded laps; null when the live session answers. */
function recordedReader(tool: EngineerToolName, args: EngineerToolArgs[EngineerToolName]): ((info: EngineerLapInfo) => Promise<EngineerToolResult<unknown>>) | null {
  if (tool === "get_lap_trace") return (info) => lapTrace(info, args as EngineerToolArgs["get_lap_trace"]);
  if (tool === "get_car_dynamics") return (info) => carDynamics(info, args as EngineerToolArgs["get_car_dynamics"]);
  if (tool === "get_lap_records") return savedRecords;
  if (tool !== "get_session_history") return null;
  const history = args as EngineerToolArgs["get_session_history"];
  return history.kind === "laps" || history.kind === "stints" ? (info) => savedHistory(info, history) : null;
}

/** Loads the stored best lap of the live car and track once per session, without making a question wait. */
class AllTimeBest {
  private sessionKey: string | null = null;
  loaded: EngineerQueryContext["allTimeBest"] = null;

  prepare({ sessionKey, gameId, carId, trackId, trackLengthM }: EngineerLapInfo): void {
    if (this.sessionKey === sessionKey || trackLengthM <= 0) return;
    this.sessionKey = sessionKey;
    this.loaded = null;
    const settle = (lap: AllTimeBestLap | null): void => { if (this.sessionKey === sessionKey) this.loaded = { sessionKey, lap }; };
    void Effect.runPromise(Effect.tryPromise(() => queryAllTimeBestLap({ gameId, carId, trackId, trackLengthM })).pipe(
      Effect.map(settle),
      Effect.catch((error) => Effect.sync(() => {
        console.warn("[RaceEngineer] The all-time best lap could not be loaded:", error);
        if (this.sessionKey === sessionKey) this.sessionKey = null;
      })),
    ));
  }
}

export function createEngineerQueryPort(calls: () => EngineerCalls = liveCalls, loadPlan: () => Promise<EngineerPlan | null> = activePlan): EngineerQueryPort {
  const readPlan = () => readOr("race plan", loadPlan, null);
  const allTimeBest = new AllTimeBest();

  async function answer(tool: EngineerToolName, args: EngineerToolArgs[EngineerToolName], lastDiscussedCarId: string | null): Promise<EngineerToolResult<unknown>> {
    const live = calls();
    const readRecorded = recordedReader(tool, args);
    if (readRecorded) {
      const info = await live.engineerLapInfo();
      return info ? readOr("recorded session", () => readRecorded(info), unavailable("The recorded laps could not be read.")) : NO_SESSION;
    }
    const isAllTime = tool === "get_section_time" && (args as EngineerToolArgs["get_section_time"]).reference === "all-time-best";
    if (isAllTime) {
      const info = await live.engineerLapInfo();
      if (info) allTimeBest.prepare(info);
    }
    return live.engineerQuery(tool as EngineerLiveTool, args as EngineerToolArgs[EngineerLiveTool], {
      lastDiscussedCarId,
      plan: tool === "get_gaps" || tool === "get_fuel_strategy" ? await readPlan() : null,
      allTimeBest: isAllTime ? allTimeBest.loaded : null,
    });
  }

  return {
    async brief() {
      const live = calls();
      const brief = await live.engineerBrief(await readPlan());
      if (brief) void live.engineerLapInfo().then((info) => { if (info) allTimeBest.prepare(info); }, () => {});
      return brief;
    },
    query: <Name extends EngineerToolName>(tool: Name, args: EngineerToolArgs[Name], { lastDiscussedCarId }: { lastDiscussedCarId: string | null }) =>
      answer(tool, args, lastDiscussedCarId) as Promise<EngineerToolResult<EngineerToolData[Name]>>,
  };
}
