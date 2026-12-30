import { isPaceLap } from "../lap-classification";
import { KNOWN_GAME_IDS, type GameId } from "../../games/ids";
import { isPracticeSession } from "./session-type";
import type { FreeRoamRunMeta, LapMeta, SessionMeta } from "./types";

export interface DashboardRequest {
  from: string;
  to: string;
  gameId?: GameId;
}
export interface DashboardMetricTotals {
  laps: number;
  positiveLaps: number;
  validLaps: number;
  drivenSeconds: number;
  validSeconds: number;
  bestLapSeconds: number | null;
  averageLapSeconds: number | null;
  tracks: number;
  cars: number;
  sessions: number;
  /** Track length times laps, over laps on tracks of known length. Null when there are none. */
  distanceMeters: number | null;
  /** Track and car combinations whose best valid lap in the interval beats every earlier one. */
  newPersonalBests: number;
}
export interface DashboardLapMetricFlags {
  positive: boolean;
  favouriteEligible: boolean;
  valid: boolean;
}

/** Shared lap-time eligibility used by dashboard materialization and personal projections. */
export function dashboardLapMetricFlags(lapTime: number, isValid: boolean, invalidReason: string | null): DashboardLapMetricFlags {
  const positive = Number.isFinite(lapTime) && lapTime > 0;
  return { positive, favouriteEligible: positive && invalidReason !== "incomplete", valid: positive && isValid };
}
interface DashboardCoverage {
  status: "complete" | "pending" | "unavailable";
  /** False only when exact metadata aggregates could not be computed. */
  metadataComplete: boolean;
  mineSessions: number;
  readySessions: number;
  pendingSessions: number;
}
export interface DashboardCardTotal { laps: number; drivenSeconds: number }
export interface DashboardCalendarBucket {
  day: string;
  from: string;
  to: string;
  validLaps: number;
  positiveLaps: number;
  cleanRate: number | null;
  drivenSeconds: number;
  podiums: number;
}
export interface DashboardEntityTotal {
  gameId: GameId;
  identity: string;
  seconds: number;
  share: number;
  /** Set when the entry is one AC EVO free-roam route rather than a whole track; `identity` stays the free-roam map's track. */
  route?: Pick<FreeRoamRunMeta, "kind" | "map" | "routeId" | "routeName">;
}
interface DashboardDistribution {
  totalSeconds: number;
  topFive: DashboardEntityTotal[];
  othersSeconds: number;
  othersShare: number;
  othersCount: number;
}
export interface DashboardFavourite {
  gameId: GameId;
  identity: string;
  nativeId: string;
  seconds: number;
  laps: number;
  sessions: number;
  distanceMeters: number | null;
  distanceLaps: number;
  /** Null = no confirmed result evidence; zero = confirmed no podiums. */
  podiums: number | null;
  /** Set when the favourite is one AC EVO free-roam route rather than a whole track; `nativeId` stays the free-roam map's track. */
  route?: Pick<FreeRoamRunMeta, "kind" | "map" | "routeId" | "routeName">;
}
export interface DashboardConsistency {
  sessions: number;
  averageStandardDeviation: number | null;
  /** Seven ascending bins: <0.1, 0.1–<0.2, 0.2–<0.5, 0.5–<1, 1–<2, 2–5 (inclusive), >5 seconds. */
  deviations: number[];
}
export type DashboardSessionType = "practice" | "qualifying" | "race" | "unknown";
interface DashboardSessionTypeShare { kind: DashboardSessionType; seconds: number; share: number }
/** Allow-listed display DTO. Never expose generic source rows or capture fields. */
export interface DashboardSessionLap { seconds: number; isValid: boolean }
export interface DashboardRecentSession {
  id: number;
  gameId: GameId;
  createdAt: string;
  sessionType: string | null;
  car: { id: string | null; name: string | null };
  track: { id: string | null; name: string | null };
  lapCount: number;
  /** Timed laps in driving order; a free-roam run holds just its own. */
  laps: DashboardSessionLap[];
  bestLapSeconds: number | null;
  /**
   * The best valid pace lap is the driver's current all-time best for this game, track (or free-roam route) and car.
   * On a tie only the earlier session, or run within a session, holds it.
   */
  isPersonalBest: boolean;
  /** Confirmed race finishing position, otherwise null. */
  finishingPosition: number | null;
  /** Set when the entry is one AC EVO free-roam run (a single lap), not a session; open it as a lap replay. */
  run?: Omit<FreeRoamRunMeta, "checkpointsMs"> & {
    lapId: number;
    lapTime: number;
    isValid: boolean;
    /** Route sector times in seconds, checkpoint to checkpoint; 0 where a bounding checkpoint was missed. */
    sectorTimes: number[];
    /** Route length in metres. */
    distanceM: number;
  };
}
export interface DashboardActivityDay { day: string; drivenSeconds: number }
export interface DashboardTrackBest {
  /** Track id; for a free-roam route, the free-roam map's track. */
  identity: string;
  name: string | null;
  bestLapSeconds: number;
  setAt: string;
  lengthMeters: number | null;
  route?: DashboardEntityTotal["route"];
}
export interface DashboardCarTotal {
  identity: string;
  name: string | null;
  seconds: number;
  laps: number;
  distanceMeters: number | null;
  /** Fraction of the interval's driven time in this game. */
  share: number;
}
// fallow-ignore-next-line unused-type -- declaration files name this type
export interface DashboardGameDetail {
  /** All time, most driven tracks first. */
  personalBests: DashboardTrackBest[];
  /** Within the interval, most driven first. */
  cars: DashboardCarTotal[];
}
export interface DashboardResponse {
  request: DashboardRequest;
  revision: number;
  coverage: DashboardCoverage;
  cards: Record<GameId, DashboardCardTotal>;
  totals: DashboardMetricTotals;
  calendar: DashboardCalendarBucket[];
  trackDistribution: DashboardDistribution;
  favouriteTrack: DashboardFavourite | null;
  favouriteCar: DashboardFavourite | null;
  consistency: DashboardConsistency;
  sessionTypes: {
    shares: DashboardSessionTypeShare[];
    totalSeconds: number;
    unknownSeconds: number;
    unknownShare: number;
    sessionsWithDuration: number;
    sessionsWithoutDuration: number;
    durationCoverage: "complete" | "partial" | "unavailable";
  };
  podiums: { total: number; first: number; second: number; third: number; available: boolean };
  recentSessions: DashboardRecentSession[];
  /** Newest owned session in scope, regardless of the interval. */
  latestSession: DashboardRecentSession | null;
  latestRecapSessionId: number | null;
  /** 112 UTC days, oldest first, ending with the interval; independent of its start. */
  activity: DashboardActivityDay[];
  /** Per-game detail; null when the request spans all games. */
  game: DashboardGameDetail | null;
}
interface DashboardReductionInput {
  revision?: number;
  coverage?: DashboardCoverage;
  carNames?: Readonly<Record<string, string>>;
  trackNames?: Readonly<Record<string, string>>;
  /** Keyed `gameId:trackId`. */
  trackLengthsMeters?: Readonly<Record<string, number>>;
  /** Free-roam route lengths, keyed `map:routeId`. */
  routeLengthsMeters?: Readonly<Record<string, number>>;
}
type DashboardLengths = Pick<DashboardReductionInput, "trackLengthsMeters" | "routeLengthsMeters">;
interface DashboardRecapIdentity {
  sessionId: number;
  gameId: GameId;
  carId: string | null;
  trackId: string | null;
  sectorLayoutKey: string | null;
  sectorCount: number;
}
interface DashboardRecapHistory {
  bestLapSeconds: number | null;
  bestSectorSeconds: Array<number | null> | null;
}
export interface DashboardUpdatedMessage { type: "dashboard_updated" }

const DAY_MS = 86_400_000;
const ACTIVITY_DAY_COUNT = 112;
const MAX_TRACK_BESTS = 5;
const MAX_CAR_TOTALS = 3;
const CONSISTENCY_BOUNDS = [0.1, 0.2, 0.5, 1, 2, 5] as const;

/** Buckets per-session lap-time standard deviations into the dashboard consistency histogram. */
export function summariseConsistency(deviations: readonly number[]): DashboardConsistency {
  const bins = Array<number>(CONSISTENCY_BOUNDS.length + 1).fill(0);
  let sum = 0;
  for (const deviation of deviations) {
    sum += deviation;
    const bucket = CONSISTENCY_BOUNDS.findIndex((bound, index) =>
      index === CONSISTENCY_BOUNDS.length - 1 ? deviation <= bound : deviation < bound);
    bins[bucket < 0 ? CONSISTENCY_BOUNDS.length : bucket]!++;
  }
  return { sessions: deviations.length, averageStandardDeviation: deviations.length ? sum / deviations.length : null, deviations: bins };
}

/** SQLite's legacy timezone-naive datetime text means UTC, on every host. */
export function dashboardInstant(value: string): number {
  const isNaiveSqlite = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(value)
    && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  const timestamp = Date.parse(isNaiveSqlite ? `${value.replace(" ", "T")}Z` : value);
  return Number.isFinite(timestamp) ? timestamp : Number.NaN;
}

export function isDashboardOwned(ownership: string | null | undefined): boolean {
  return ownership === "mine";
}

/** Exact half-open UTC instant membership. */
export function isInDashboardInterval(createdAt: string, from: string, to: string): boolean {
  const timestamp = dashboardInstant(createdAt);
  const start = dashboardInstant(from);
  const end = dashboardInstant(to);
  return Number.isFinite(timestamp) && Number.isFinite(start) && Number.isFinite(end)
    && start < end && timestamp >= start && timestamp < end;
}

function canonicalIdentity(native: string | null | undefined): { key: string; display: string } | null {
  return native != null && native !== "" && native !== "-1"
    ? { key: native, display: native }
    : null;
}

export function dashboardTrackIdentity(gameId: GameId, trackId: string | null | undefined): string | null {
  const identity = canonicalIdentity(trackId);
  return identity ? JSON.stringify([gameId, identity.key]) : null;
}
export function dashboardCarIdentity(gameId: GameId, carId: string | null | undefined): string | null {
  const identity = canonicalIdentity(carId);
  return identity ? JSON.stringify([gameId, identity.key]) : null;
}

export function validateDashboardRequest(request: DashboardRequest): boolean {
  const from = dashboardInstant(request.from);
  const to = dashboardInstant(request.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to || to - from > 366 * DAY_MS) return false;
  if (request.gameId !== undefined && !(KNOWN_GAME_IDS as readonly string[]).includes(request.gameId)) return false;
  return true;
}

/** UTC days of the activity calendar, oldest first, ending on the day of the instant just before `to`. */
export function dashboardActivityDays(to: string): string[] {
  const lastDay = Math.floor((dashboardInstant(to) - 1) / DAY_MS) * DAY_MS;
  return Array.from({ length: ACTIVITY_DAY_COUNT }, (_, index) =>
    new Date(lastDay - (ACTIVITY_DAY_COUNT - 1 - index) * DAY_MS).toISOString().slice(0, 10));
}

/** The most driven tracks and routes that have a best lap. */
export function selectDashboardTrackBests<T extends { identity: string; seconds: number; best: number | null; route?: DashboardEntityTotal["route"] }>(
  tracks: Iterable<T>,
): Array<T & { best: number }> {
  return [...tracks].filter((track): track is T & { best: number } => track.best !== null)
    .sort((a, b) => b.seconds - a.seconds || a.identity.localeCompare(b.identity)
      || (a.route?.routeId ?? "").localeCompare(b.route?.routeId ?? ""))
    .slice(0, MAX_TRACK_BESTS);
}

/** The most driven cars as shares of the interval's driven time. */
export function selectDashboardCarTotals(cars: Iterable<Omit<DashboardCarTotal, "share">>, drivenSeconds: number): DashboardCarTotal[] {
  return [...cars].filter((car) => car.laps > 0 && car.seconds > 0)
    .sort((a, b) => b.seconds - a.seconds || b.laps - a.laps || a.identity.localeCompare(b.identity))
    .slice(0, MAX_CAR_TOTALS)
    .map((car) => ({ ...car, share: drivenSeconds ? car.seconds / drivenSeconds : 0 }));
}

/** Driven time per track or route: the five most driven, and the rest as one sum. */
export function distributeDashboardTracks(
  tracks: Iterable<Pick<DashboardEntityTotal, "gameId" | "identity" | "seconds" | "route"> & { key?: string }>,
): DashboardDistribution {
  const ranked = [...tracks].sort((a, b) => b.seconds - a.seconds || a.gameId.localeCompare(b.gameId)
    || a.identity.localeCompare(b.identity) || (a.key ?? "").localeCompare(b.key ?? ""));
  const totalSeconds = ranked.reduce((sum, track) => sum + track.seconds, 0);
  const others = ranked.slice(5);
  const othersSeconds = others.reduce((sum, track) => sum + track.seconds, 0);
  return {
    totalSeconds,
    topFive: ranked.slice(0, 5).map((track) => ({
      gameId: track.gameId, identity: track.identity,
      seconds: track.seconds, share: totalSeconds ? track.seconds / totalSeconds : 0,
      ...(track.route ? { route: track.route } : {}),
    })),
    othersSeconds,
    othersShare: totalSeconds ? othersSeconds / totalSeconds : 0,
    othersCount: others.length,
  };
}

function calendarBounds(request: DashboardRequest): Array<{ day: string; from: number; to: number }> {
  const start = dashboardInstant(request.from);
  const end = dashboardInstant(request.to);
  const firstDate = new Date(start);
  firstDate.setUTCHours(0, 0, 0, 0);
  const lastDate = new Date(end - 1);
  lastDate.setUTCHours(0, 0, 0, 0);
  const count = Math.floor((lastDate.getTime() - firstDate.getTime()) / DAY_MS) + 1;
  if (count < 1 || count > 367) return [];
  const result: Array<{ day: string; from: number; to: number }> = [];
  for (let index = 0; index < count; index++) {
    const dayStart = firstDate.getTime() + index * DAY_MS;
    const dayEnd = dayStart + DAY_MS;
    result.push({
      day: new Date(dayStart).toISOString().slice(0, 10),
      from: Math.max(start, dayStart),
      to: Math.min(end, dayEnd),
    });
  }
  return result;
}

interface MutableTotals {
  laps: number; positiveLaps: number; validLaps: number; paceValidLaps: number; drivenSeconds: number; validSeconds: number; paceValidSeconds: number;
  bestLapSeconds: number | null; tracks: Set<string>; cars: Set<string>; sessions: Set<number>;
  distanceMeters: number | null;
}
function emptyTotals(): MutableTotals {
  return { laps: 0, positiveLaps: 0, validLaps: 0, paceValidLaps: 0, drivenSeconds: 0, validSeconds: 0, paceValidSeconds: 0, bestLapSeconds: null, tracks: new Set(), cars: new Set(), sessions: new Set(), distanceMeters: null };
}
function finishTotals(value: MutableTotals, personalBests: PersonalBests): DashboardMetricTotals {
  return {
    laps: value.laps, positiveLaps: value.positiveLaps, validLaps: value.validLaps,
    drivenSeconds: value.drivenSeconds, validSeconds: value.validSeconds,
    bestLapSeconds: value.bestLapSeconds,
    averageLapSeconds: value.paceValidLaps ? value.paceValidSeconds / value.paceValidLaps : null,
    tracks: value.tracks.size, cars: value.cars.size, sessions: value.sessions.size,
    distanceMeters: value.distanceMeters, newPersonalBests: countNewPersonalBests(personalBests),
  };
}
function finitePositive(value: number): boolean { return Number.isFinite(value) && value > 0 }
function isValidPaceLap(lap: LapMeta): boolean { return lap.isValid && isPaceLap(lap.classification) && finitePositive(lap.lapTime) }
function lapRoute(lap: LapMeta): LapMeta["freeRoamRun"] { return lap.invalidReason === "incomplete" ? undefined : lap.freeRoamRun }
function lapLengthMeters(lap: LapMeta, lengths: DashboardLengths): number | null {
  const route = lapRoute(lap);
  const length = route ? lengths.routeLengthsMeters?.[`${route.map}:${route.routeId}`] : lengths.trackLengthsMeters?.[`${lap.gameId}:${lap.trackId}`];
  return length !== undefined && finitePositive(length) ? length : null;
}

type PersonalBests = Map<string, { period: number | null; prior: number | null }>;
function addPersonalBestLap(personalBests: PersonalBests, lap: LapMeta, request: DashboardRequest): void {
  if (!lap.gameId || !isValidPaceLap(lap)) return;
  const track = dashboardTrackIdentity(lap.gameId, lap.trackId), car = dashboardCarIdentity(lap.gameId, lap.carId);
  if (!track || !car) return;
  const field = isInDashboardInterval(lap.createdAt, request.from, request.to) ? "period"
    : dashboardInstant(lap.createdAt) < dashboardInstant(request.from) ? "prior" : null;
  if (!field) return;
  const key = JSON.stringify([track, lapRoute(lap)?.routeId ?? null, car]);
  const bests = personalBests.get(key) ?? { period: null, prior: null };
  bests[field] = Math.min(bests[field] ?? lap.lapTime, lap.lapTime);
  personalBests.set(key, bests);
}
function countNewPersonalBests(personalBests: PersonalBests): number {
  return [...personalBests.values()].filter(({ period, prior }) => period !== null && (prior === null || period < prior)).length;
}

interface BestLapHolder { sessionId: number; lapTime: number; order: readonly number[] }
type BestLapHolders = Map<string, BestLapHolder>;
function beatsHolder(candidate: BestLapHolder, holder: BestLapHolder): boolean {
  if (candidate.lapTime !== holder.lapTime) return candidate.lapTime < holder.lapTime;
  const index = candidate.order.findIndex((value, position) => value !== holder.order[position]);
  return index >= 0 && candidate.order[index]! < holder.order[index]!;
}
function addBestLapHolder(holders: BestLapHolders, lap: LapMeta, sessionStart: number): void {
  if (!lap.gameId || !isValidPaceLap(lap)) return;
  const track = dashboardTrackIdentity(lap.gameId, lap.trackId), car = dashboardCarIdentity(lap.gameId, lap.carId);
  if (!track || !car) return;
  const route = lapRoute(lap);
  const key = JSON.stringify([track, route?.map ?? null, route?.routeId ?? null, car]);
  const candidate = { sessionId: lap.sessionId, lapTime: lap.lapTime, order: [sessionStart, lap.sessionId, dashboardInstant(lap.createdAt), lap.id] };
  const holder = holders.get(key);
  if (!holder || beatsHolder(candidate, holder)) holders.set(key, candidate);
}

/** A race position counts only when the result is confirmed and the driver finished. */
function confirmedFinishingPosition(session: SessionMeta): number | null {
  const position = session.finishingPosition;
  return session.resultOutcomeStatus === "confirmed" && session.resultClassification === "finished"
    && session.sessionType?.trim().toLowerCase().startsWith("race")
    && typeof position === "number" && Number.isInteger(position) && position > 0 ? position : null;
}
export function classifySessionType(value: string | null | undefined): DashboardSessionType {
  const kind = value?.trim().toLowerCase();
  if (isPracticeSession(kind)) return "practice";
  if (kind?.startsWith("qualifying") || kind?.startsWith("qualify") || kind?.includes("sprint-shootout")) return "qualifying";
  if (kind?.startsWith("race")) return "race";
  return "unknown";
}
function entityKey(gameId: GameId, identity: string): string { return JSON.stringify([gameId, identity]) }
function fieldIdentity(item: LapMeta | SessionMeta, field: "track" | "car") {
  return canonicalIdentity(field === "track" ? item.trackId : item.carId);
}

interface EntityAccumulator {
  gameId: GameId; identity: string; display: string;
  seconds: number; laps: number; sessionIds: Set<number>; distanceMeters: number; distanceLaps: number;
  hasDistance: boolean; podiums: number; hasPodiumEvidence: boolean;
}
function addEntityLap(
  aggregates: Map<string, EntityAccumulator>, lap: LapMeta,
  identity: { key: string; display: string }, trackLength: number | undefined,
): void {
  const key = entityKey(lap.gameId!, identity.key);
  let aggregate = aggregates.get(key);
  if (!aggregate) {
    aggregate = {
      gameId: lap.gameId!, identity: identity.key, display: identity.display,
      seconds: 0, laps: 0, sessionIds: new Set(), distanceMeters: 0, distanceLaps: 0,
      hasDistance: false, podiums: 0, hasPodiumEvidence: false,
    };
    aggregates.set(key, aggregate);
  }
  aggregate.seconds += lap.lapTime;
  aggregate.laps++;
  aggregate.sessionIds.add(lap.sessionId);
  if (trackLength !== undefined && finitePositive(trackLength)) {
    aggregate.distanceMeters += trackLength;
    aggregate.distanceLaps++;
    aggregate.hasDistance = true;
  }
}
/** Without `from` and `to`, sessions of any time. */
type DashboardSessionScope = Pick<DashboardRequest, "gameId"> & Partial<Pick<DashboardRequest, "from" | "to">>;
function exactOwnedSessions(sessions: readonly SessionMeta[], request: DashboardSessionScope): Map<number, SessionMeta> {
  const result = new Map<number, SessionMeta>();
  for (const session of sessions) {
    if (!isDashboardOwned(session.ownership) || !session.gameId || (request.gameId && session.gameId !== request.gameId)
      || !Number.isFinite(dashboardInstant(session.createdAt))
      || (request.from !== undefined && request.to !== undefined && !isInDashboardInterval(session.createdAt, request.from, request.to))) continue;
    const prior = result.get(session.id);
    if (!prior || dashboardInstant(session.createdAt) > dashboardInstant(prior.createdAt)) result.set(session.id, session);
  }
  return result;
}

export function selectDashboardRecentSessions(
  sessions: readonly SessionMeta[], request: DashboardSessionScope,
  names: { carNames?: Readonly<Record<string, string>>; trackNames?: Readonly<Record<string, string>> } = {},
  limit = 10,
): Omit<DashboardRecentSession, "isPersonalBest" | "laps">[] {
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.min(10, Math.floor(limit))) : 0;
  return [...exactOwnedSessions(sessions, request).values()]
    .sort((a, b) => dashboardInstant(b.createdAt) - dashboardInstant(a.createdAt) || b.id - a.id)
    .slice(0, safeLimit)
    .map((session) => ({
      id: session.id, gameId: session.gameId!, createdAt: session.createdAt, sessionType: session.sessionType ?? null,
      car: { id: session.carId ?? null, name: names.carNames?.[`${session.gameId}:${session.carId}`] ?? null },
      track: { id: session.trackId ?? null, name: names.trackNames?.[`${session.gameId}:${session.trackId}`] ?? null },
      lapCount: session.lapCount ?? 0, bestLapSeconds: session.bestLapTime ?? null,
      finishingPosition: confirmedFinishingPosition(session),
    }));
}

export function isDashboardRecapEligible(session: Pick<SessionMeta, "ownership" | "gameId">, gameId: GameId): boolean {
  return isDashboardOwned(session.ownership) && session.gameId === gameId;
}

export function reduceDashboardRecapHistory(
  current: DashboardRecapIdentity, sessions: readonly SessionMeta[], laps: readonly LapMeta[],
  sectorLayoutBySession: Readonly<Record<number, string | null>>,
): DashboardRecapHistory {
  const ids = new Set<number>();
  const car = dashboardCarIdentity(current.gameId, current.carId);
  const track = dashboardTrackIdentity(current.gameId, current.trackId);
  if (car === null || track === null) return { bestLapSeconds: null, bestSectorSeconds: null };
  for (const session of sessions) {
    if (session.id === current.sessionId || !isDashboardOwned(session.ownership) || session.gameId !== current.gameId
      || dashboardCarIdentity(current.gameId, session.carId) !== car
      || dashboardTrackIdentity(current.gameId, session.trackId) !== track) continue;
    ids.add(session.id);
  }
  let bestLapSeconds: number | null = null;
  let sectorEvidence = false;
  const bestSectorSeconds: Array<number | null> = Array.from({ length: current.sectorCount }, () => null);
  for (const lap of laps) {
    if (!ids.has(lap.sessionId) || lap.gameId !== current.gameId || !isDashboardOwned(lap.ownership)
      || !lap.isValid || !isPaceLap(lap.classification) || !finitePositive(lap.lapTime)) continue;
    bestLapSeconds = bestLapSeconds === null ? lap.lapTime : Math.min(bestLapSeconds, lap.lapTime);
    if (current.sectorCount < 2 || current.sectorLayoutKey === null || sectorLayoutBySession[lap.sessionId] !== current.sectorLayoutKey
      || !lap.sectorTimes || lap.sectorTimes.length !== current.sectorCount || !lap.sectorTimes.every(finitePositive)) continue;
    sectorEvidence = true;
    for (let index = 0; index < current.sectorCount; index++) {
      const time = lap.sectorTimes[index]!;
      bestSectorSeconds[index] = bestSectorSeconds[index] === null ? time : Math.min(bestSectorSeconds[index]!, time);
    }
  }
  return { bestLapSeconds, bestSectorSeconds: sectorEvidence ? bestSectorSeconds : null };
}

function addLapTime(totals: MutableTotals, lap: LapMeta): void {
  if (!finitePositive(lap.lapTime)) return;
  totals.positiveLaps++;
  totals.drivenSeconds += lap.lapTime;
  if (!lap.isValid) return;
  totals.validLaps++;
  totals.validSeconds += lap.lapTime;
  if (!isPaceLap(lap.classification)) return;
  totals.paceValidLaps++;
  totals.paceValidSeconds += lap.lapTime;
  totals.bestLapSeconds = Math.min(totals.bestLapSeconds ?? lap.lapTime, lap.lapTime);
}

/** Independent simple reference reducer; retains no source rows or per-lap arrays. */
export function reduceDashboardLaps(laps: readonly LapMeta[], request: DashboardRequest, lengths: DashboardLengths = {}): DashboardMetricTotals {
  const totals = emptyTotals();
  const personalBests: PersonalBests = new Map();
  for (const lap of laps) {
    if (!isDashboardOwned(lap.ownership) || !lap.gameId || (request.gameId && lap.gameId !== request.gameId)) continue;
    addPersonalBestLap(personalBests, lap, request);
    if (!isInDashboardInterval(lap.createdAt, request.from, request.to)) continue;
    totals.laps++;
    const lengthMeters = lapLengthMeters(lap, lengths);
    if (lengthMeters !== null) totals.distanceMeters = (totals.distanceMeters ?? 0) + lengthMeters;
    totals.sessions.add(lap.sessionId);
    const track = dashboardTrackIdentity(lap.gameId, lap.trackId);
    const car = dashboardCarIdentity(lap.gameId, lap.carId);
    if (track) totals.tracks.add(track);
    if (car) totals.cars.add(car);
    addLapTime(totals, lap);
  }
  return finishTotals(totals, personalBests);
}

function bucketAt<T extends { from: number; to: number }>(timestamp: number, buckets: readonly T[]): T | undefined {
  let low = 0;
  let high = buckets.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    const bucket = buckets[middle]!;
    if (timestamp < bucket.from) high = middle - 1;
    else if (timestamp >= bucket.to) low = middle + 1;
    else return bucket;
  }
  return undefined;
}

interface SessionLapFacts { laps: number; best: number | null; timed: (DashboardSessionLap & { lapNumber: number; id: number })[] }
function addSessionLap(sessionFacts: Map<number, SessionLapFacts>, lap: LapMeta): void {
  const facts = sessionFacts.get(lap.sessionId) ?? { laps: 0, best: null, timed: [] };
  facts.laps++;
  if (finitePositive(lap.lapTime)) facts.timed.push({ seconds: lap.lapTime, isValid: lap.isValid, lapNumber: lap.lapNumber, id: lap.id });
  if (isValidPaceLap(lap)) facts.best = Math.min(facts.best ?? lap.lapTime, lap.lapTime);
  sessionFacts.set(lap.sessionId, facts);
}

function addActivitySeconds(activitySeconds: Map<string, number>, setAt: number, lapTime: number): void {
  const day = new Date(setAt).toISOString().slice(0, 10);
  const seconds = activitySeconds.get(day);
  if (seconds !== undefined) activitySeconds.set(day, seconds + lapTime);
}

interface TrackBestAccumulator {
  identity: string; seconds: number; best: number | null; setAt: number; lengthMeters: number | null; route: DashboardEntityTotal["route"];
}
/** On equal times the lap that was set first keeps the record. */
function beatsTrackBest(lapTime: number, setAt: number, track: TrackBestAccumulator): boolean {
  if (track.best === null || lapTime < track.best) return true;
  return lapTime === track.best && setAt < track.setAt;
}
function addTrackBestLap(trackBests: Map<string, TrackBestAccumulator>, lap: LapMeta, setAt: number, lengthMeters: number | null): void {
  const identity = canonicalIdentity(lap.trackId);
  if (!identity) return;
  const run = lapRoute(lap);
  const key = JSON.stringify([identity.key, run?.routeId ?? null]);
  const track = trackBests.get(key) ?? {
    identity: identity.display, seconds: 0, best: null, setAt, lengthMeters,
    route: run && { kind: run.kind, map: run.map, routeId: run.routeId, routeName: run.routeName },
  };
  track.seconds += lap.lapTime;
  if (isValidPaceLap(lap) && beatsTrackBest(lap.lapTime, setAt, track)) {
    track.best = lap.lapTime;
    track.setAt = setAt;
  }
  trackBests.set(key, track);
}

function addCarLap(
  carTotals: Map<string, Omit<DashboardCarTotal, "share">>, lap: LapMeta, car: { key: string; display: string },
  lengthMeters: number | null, carNames: DashboardReductionInput["carNames"],
): void {
  const total = carTotals.get(car.key) ?? {
    identity: car.display, name: carNames?.[`${lap.gameId}:${lap.carId}`] ?? null, seconds: 0, laps: 0, distanceMeters: null,
  };
  total.laps++;
  if (finitePositive(lap.lapTime)) total.seconds += lap.lapTime;
  if (lengthMeters !== null) total.distanceMeters = (total.distanceMeters ?? 0) + lengthMeters;
  carTotals.set(car.key, total);
}

interface CalendarAccumulator { day: string; from: number; to: number; validLaps: number; positiveLaps: number; drivenSeconds: number; podiums: number }
function addCalendarLap(buckets: readonly CalendarAccumulator[], lap: LapMeta): void {
  const bucket = bucketAt(dashboardInstant(lap.createdAt), buckets);
  if (!bucket) return;
  bucket.positiveLaps++;
  bucket.drivenSeconds += lap.lapTime;
  if (lap.isValid) bucket.validLaps++;
}

interface SessionMoments { count: number; mean: number; m2: number; context: string | null; mismatch: boolean }
function addConsistencyLap(consistency: Map<number, SessionMoments>, lap: LapMeta): void {
  const trackKey = dashboardTrackIdentity(lap.gameId!, lap.trackId);
  const carKey = dashboardCarIdentity(lap.gameId!, lap.carId);
  const context = trackKey && carKey ? JSON.stringify([lap.gameId, trackKey, carKey]) : null;
  const state = consistency.get(lap.sessionId) ?? { count: 0, mean: 0, m2: 0, context, mismatch: false };
  if (state.context !== context || !context) state.mismatch = true;
  state.count++;
  const delta = lap.lapTime - state.mean;
  state.mean += delta / state.count;
  state.m2 += delta * (lap.lapTime - state.mean);
  consistency.set(lap.sessionId, state);
}
function standardDeviation({ count, mean, m2 }: SessionMoments): number {
  const variance = m2 / count;
  if (!Number.isFinite(mean) || !Number.isFinite(m2) || !Number.isFinite(variance)) {
    throw new RangeError("Non-finite dashboard consistency variance");
  }
  // Only absorb floating-point roundoff; materially negative variance signals corrupt state.
  const tolerance = Number.EPSILON * Math.max(1, mean * mean) * count * 16;
  if (!Number.isFinite(tolerance)) throw new RangeError("Non-finite dashboard consistency tolerance");
  if (variance < -tolerance) throw new RangeError("Negative dashboard consistency variance");
  const deviation = Math.sqrt(variance < 0 ? 0 : variance);
  if (!Number.isFinite(deviation)) throw new RangeError("Non-finite dashboard consistency deviation");
  return deviation;
}
function sessionDeviations(consistency: Iterable<SessionMoments>): number[] {
  const deviations: number[] = [];
  for (const moments of consistency) {
    if (moments.count < 2 || moments.mismatch || moments.context === null) continue;
    deviations.push(standardDeviation(moments));
  }
  return deviations;
}

const ENTITY_KINDS = ["track", "car"] as const;
type FavouriteAccumulators = Record<typeof ENTITY_KINDS[number], Map<string, EntityAccumulator>>;
function sessionFavourite(favourites: FavouriteAccumulators, session: SessionMeta, kind: typeof ENTITY_KINDS[number]): EntityAccumulator | undefined {
  const identity = fieldIdentity(session, kind);
  return identity ? favourites[kind].get(entityKey(session.gameId!, identity.key)) : undefined;
}
function addPodiumEvidence(favourites: FavouriteAccumulators, session: SessionMeta, isPodium: boolean): void {
  for (const kind of ENTITY_KINDS) {
    const favourite = sessionFavourite(favourites, session, kind);
    if (!favourite) continue;
    favourite.hasPodiumEvidence = true;
    if (isPodium) favourite.podiums++;
  }
}
function addPodiums(
  sessions: Iterable<SessionMeta>, buckets: readonly CalendarAccumulator[], favourites: FavouriteAccumulators,
): DashboardResponse["podiums"] {
  let first = 0, second = 0, third = 0;
  let available = false;
  for (const session of sessions) {
    const position = confirmedFinishingPosition(session);
    if (position === null) continue;
    available = true;
    if (position === 1) first++;
    else if (position === 2) second++;
    else if (position === 3) third++;
    const isPodium = position <= 3;
    const bucket = bucketAt(dashboardInstant(session.createdAt), buckets);
    if (bucket && isPodium) bucket.podiums++;
    addPodiumEvidence(favourites, session, isPodium);
  }
  return { total: first + second + third, first, second, third, available };
}

function beatsFavourite(entity: EntityAccumulator, winner: EntityAccumulator): boolean {
  if (entity.seconds !== winner.seconds) return entity.seconds > winner.seconds;
  if (entity.laps !== winner.laps) return entity.laps > winner.laps;
  if (entity.gameId !== winner.gameId) return entity.gameId.localeCompare(winner.gameId) < 0;
  return entity.identity.localeCompare(winner.identity) < 0;
}
function chooseFavourite(entities: Iterable<EntityAccumulator>): DashboardFavourite | null {
  let winner: EntityAccumulator | undefined;
  for (const entity of entities) {
    if (!winner || beatsFavourite(entity, winner)) winner = entity;
  }
  return winner ? {
    gameId: winner.gameId, identity: winner.identity, nativeId: winner.display,
    seconds: winner.seconds, laps: winner.laps, sessions: winner.sessionIds.size,
    distanceMeters: winner.hasDistance ? winner.distanceMeters : null, distanceLaps: winner.distanceLaps,
    podiums: winner.hasPodiumEvidence ? winner.podiums : null,
  } : null;
}

function summariseSessionTypes(sessions: Iterable<SessionMeta>): DashboardResponse["sessionTypes"] {
  const typeSeconds: Record<DashboardSessionType, number> = { practice: 0, qualifying: 0, race: 0, unknown: 0 };
  let sessionsWithDuration = 0;
  let sessionsWithoutDuration = 0;
  for (const session of sessions) {
    const duration = session.elapsedSeconds;
    if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0) {
      sessionsWithoutDuration++;
      continue;
    }
    sessionsWithDuration++;
    typeSeconds[classifySessionType(session.sessionType)] += duration;
  }
  const totalSeconds = Object.values(typeSeconds).reduce((sum, duration) => sum + duration, 0);
  const share = (seconds: number) => totalSeconds ? seconds / totalSeconds : 0;
  return {
    shares: (Object.entries(typeSeconds) as Array<[DashboardSessionType, number]>).map(([kind, seconds]) => ({ kind, seconds, share: share(seconds) })),
    totalSeconds, unknownSeconds: typeSeconds.unknown, unknownShare: share(typeSeconds.unknown),
    sessionsWithDuration, sessionsWithoutDuration,
    durationCoverage: sessionsWithDuration === 0 ? "unavailable" : sessionsWithoutDuration > 0 ? "partial" : "complete",
  };
}

/** Fastest all-time best each session still holds. */
function heldBestBySession(holders: Iterable<BestLapHolder>): Map<number, number> {
  const held = new Map<number, number>();
  for (const { sessionId, lapTime } of holders) held.set(sessionId, Math.min(held.get(sessionId) ?? lapTime, lapTime));
  return held;
}

export function reduceDashboard(
  laps: readonly LapMeta[], sessions: readonly SessionMeta[], request: DashboardRequest,
  input: DashboardReductionInput = {},
): DashboardResponse {
  if (!validateDashboardRequest(request)) throw new RangeError("Invalid dashboard request");
  const coverage = input.coverage ?? { status: "complete", metadataComplete: true, mineSessions: 0, readySessions: 0, pendingSessions: 0 };
  const cards = Object.fromEntries(KNOWN_GAME_IDS.map((id) => [id, { laps: 0, drivenSeconds: 0 }])) as Record<GameId, DashboardCardTotal>;
  const totals = emptyTotals();
  const buckets: CalendarAccumulator[] = calendarBounds(request).map((bucket) => ({ ...bucket, validLaps: 0, positiveLaps: 0, drivenSeconds: 0, podiums: 0 }));
  const tracks = new Map<string, EntityAccumulator>();
  const favourites: FavouriteAccumulators = { track: new Map(), car: new Map() };
  const consistency = new Map<number, SessionMoments>();
  const sessionFacts = new Map<number, SessionLapFacts>();
  const ownedSessions = exactOwnedSessions(sessions, request);
  const personalBests: PersonalBests = new Map();
  const allTimeSessions = exactOwnedSessions(sessions, { gameId: request.gameId });
  const bestLapHolders: BestLapHolders = new Map();
  const activitySeconds = new Map(dashboardActivityDays(request.to).map((day) => [day, 0]));
  const trackBests = new Map<string, TrackBestAccumulator>();
  const carTotals = new Map<string, Omit<DashboardCarTotal, "share">>();

  for (const lap of laps) {
    if (!isDashboardOwned(lap.ownership) || !lap.gameId) continue;
    const isTimed = finitePositive(lap.lapTime);
    const isSelectedGame = !request.gameId || lap.gameId === request.gameId;
    const lengthMeters = lapLengthMeters(lap, input);
    if (isSelectedGame) {
      const setAt = dashboardInstant(lap.createdAt);
      if (!Number.isFinite(setAt)) continue;
      addPersonalBestLap(personalBests, lap, request);
      const lapSession = allTimeSessions.get(lap.sessionId);
      addBestLapHolder(bestLapHolders, lap, lapSession ? dashboardInstant(lapSession.createdAt) : setAt);
      addSessionLap(sessionFacts, lap);
      if (isTimed) {
        addActivitySeconds(activitySeconds, setAt, lap.lapTime);
        if (request.gameId) addTrackBestLap(trackBests, lap, setAt, lengthMeters);
      }
    }

    if (!isInDashboardInterval(lap.createdAt, request.from, request.to)) continue;
    const card = cards[lap.gameId];
    if (card) {
      card.laps++;
      if (isTimed) card.drivenSeconds += lap.lapTime;
    }
    if (!isSelectedGame) continue;

    const track = canonicalIdentity(lap.trackId);
    const car = canonicalIdentity(lap.carId);
    totals.laps++;
    totals.sessions.add(lap.sessionId);
    if (track) totals.tracks.add(entityKey(lap.gameId, track.key));
    if (car) totals.cars.add(entityKey(lap.gameId, car.key));
    if (lengthMeters !== null) totals.distanceMeters = (totals.distanceMeters ?? 0) + lengthMeters;
    addLapTime(totals, lap);
    if (car) addCarLap(carTotals, lap, car, lengthMeters, input.carNames);
    if (!isTimed) continue;

    addCalendarLap(buckets, lap);
    const trackLength = lap.trackId != null ? input.trackLengthsMeters?.[`${lap.gameId}:${lap.trackId}`] : undefined;
    if (track) addEntityLap(tracks, lap, track, trackLength);
    if (lap.invalidReason !== "incomplete") {
      if (track) addEntityLap(favourites.track, lap, track, trackLength);
      if (car) addEntityLap(favourites.car, lap, car, trackLength);
    }
    if (isValidPaceLap(lap) && ownedSessions.has(lap.sessionId)) addConsistencyLap(consistency, lap);
  }

  for (const session of ownedSessions.values()) {
    for (const kind of ENTITY_KINDS) sessionFavourite(favourites, session, kind)?.sessionIds.add(session.id);
  }
  const podiums = addPodiums(ownedSessions.values(), buckets, favourites);
  const consistencySummary = summariseConsistency(sessionDeviations(consistency.values()));

  const names = { carNames: input.carNames, trackNames: input.trackNames };
  const heldBests = heldBestBySession(bestLapHolders.values());
  const withLapFacts = (session: Omit<DashboardRecentSession, "isPersonalBest" | "laps">): DashboardRecentSession => {
    const facts = sessionFacts.get(session.id);
    return { ...session, lapCount: session.lapCount || facts?.laps || 0, bestLapSeconds: session.bestLapSeconds ?? facts?.best ?? null,
      laps: (facts?.timed ?? []).sort((a, b) => a.lapNumber - b.lapNumber || a.id - b.id).map(({ seconds, isValid }) => ({ seconds, isValid })),
      isPersonalBest: facts != null && facts.best !== null && heldBests.get(session.id) === facts.best };
  };
  const recentSessions = selectDashboardRecentSessions(sessions, request, names).map(withLapFacts);
  const latestSession = selectDashboardRecentSessions(sessions, { gameId: request.gameId }, names, 1).map(withLapFacts)[0] ?? null;
  const calendar: DashboardCalendarBucket[] = buckets.map((bucket) => ({
    day: bucket.day, from: new Date(bucket.from).toISOString(), to: new Date(bucket.to).toISOString(),
    validLaps: bucket.validLaps, positiveLaps: bucket.positiveLaps,
    cleanRate: bucket.positiveLaps ? bucket.validLaps / bucket.positiveLaps : null,
    drivenSeconds: bucket.drivenSeconds, podiums: bucket.podiums,
  }));
  return {
    request, revision: input.revision ?? 0, coverage, cards, totals: finishTotals(totals, personalBests), calendar,
    trackDistribution: distributeDashboardTracks(tracks.values()),
    favouriteTrack: chooseFavourite(favourites.track.values()), favouriteCar: chooseFavourite(favourites.car.values()),
    consistency: consistencySummary,
    sessionTypes: summariseSessionTypes(ownedSessions.values()),
    podiums,
    recentSessions, latestSession, latestRecapSessionId: latestSession?.id ?? null,
    activity: [...activitySeconds].map(([day, drivenSeconds]) => ({ day, drivenSeconds })),
    game: request.gameId ? {
      personalBests: selectDashboardTrackBests(trackBests.values()).map((track) => ({
        identity: track.identity, name: input.trackNames?.[`${request.gameId}:${track.identity}`] ?? null,
        bestLapSeconds: track.best, setAt: new Date(track.setAt).toISOString(), lengthMeters: track.lengthMeters,
        ...(track.route ? { route: track.route } : {}),
      })),
      cars: selectDashboardCarTotals(carTotals.values(), totals.drivenSeconds),
    } : null,
  };
}
