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
export interface DashboardCoverage {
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
export interface DashboardDistribution {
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
export interface DashboardSessionTypeShare { kind: DashboardSessionType; seconds: number; share: number }
/** Allow-listed display DTO. Never expose generic source rows or capture fields. */
export interface DashboardRecentSession {
  id: number;
  gameId: GameId;
  createdAt: string;
  sessionType: string | null;
  car: { id: string | null; name: string | null };
  track: { id: string | null; name: string | null };
  lapCount: number;
  bestLapSeconds: number | null;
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
  latestRecapSessionId: number | null;
}
export interface DashboardReductionInput {
  revision?: number;
  coverage?: DashboardCoverage;
  carNames?: Readonly<Record<string, string>>;
  trackNames?: Readonly<Record<string, string>>;
  trackLengthsMeters?: Readonly<Record<string, number>>;
}
export interface DashboardRecapIdentity {
  sessionId: number;
  gameId: GameId;
  carId: string | null;
  trackId: string | null;
  sectorLayoutKey: string | null;
  sectorCount: number;
}
export interface DashboardRecapHistory {
  bestLapSeconds: number | null;
  bestSectorSeconds: Array<number | null> | null;
}
export interface DashboardUpdatedMessage { type: "dashboard_updated" }

const DAY_MS = 86_400_000;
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
}
function emptyTotals(): MutableTotals {
  return { laps: 0, positiveLaps: 0, validLaps: 0, paceValidLaps: 0, drivenSeconds: 0, validSeconds: 0, paceValidSeconds: 0, bestLapSeconds: null, tracks: new Set(), cars: new Set(), sessions: new Set() };
}
function finishTotals(value: MutableTotals): DashboardMetricTotals {
  return {
    laps: value.laps, positiveLaps: value.positiveLaps, validLaps: value.validLaps,
    drivenSeconds: value.drivenSeconds, validSeconds: value.validSeconds,
    bestLapSeconds: value.bestLapSeconds,
    averageLapSeconds: value.paceValidLaps ? value.paceValidSeconds / value.paceValidLaps : null,
    tracks: value.tracks.size, cars: value.cars.size, sessions: value.sessions.size,
  };
}
function finitePositive(value: number): boolean { return Number.isFinite(value) && value > 0 }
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
function exactOwnedSessions(sessions: readonly SessionMeta[], request: DashboardRequest): Map<number, SessionMeta> {
  const result = new Map<number, SessionMeta>();
  for (const session of sessions) {
    if (!isDashboardOwned(session.ownership) || !session.gameId || (request.gameId && session.gameId !== request.gameId)
      || !isInDashboardInterval(session.createdAt, request.from, request.to)) continue;
    const prior = result.get(session.id);
    if (!prior || dashboardInstant(session.createdAt) > dashboardInstant(prior.createdAt)) result.set(session.id, session);
  }
  return result;
}

export function selectDashboardRecentSessions(
  sessions: readonly SessionMeta[], request: DashboardRequest,
  names: { carNames?: Readonly<Record<string, string>>; trackNames?: Readonly<Record<string, string>> } = {},
  limit = 10,
): DashboardRecentSession[] {
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.min(10, Math.floor(limit))) : 0;
  return [...exactOwnedSessions(sessions, request).values()]
    .sort((a, b) => dashboardInstant(b.createdAt) - dashboardInstant(a.createdAt) || b.id - a.id)
    .slice(0, safeLimit)
    .map((session) => ({
      id: session.id, gameId: session.gameId!, createdAt: session.createdAt, sessionType: session.sessionType ?? null,
      car: { id: session.carId ?? null, name: names.carNames?.[`${session.gameId}:${session.carId}`] ?? null },
      track: { id: session.trackId ?? null, name: names.trackNames?.[`${session.gameId}:${session.trackId}`] ?? null },
      lapCount: session.lapCount ?? 0, bestLapSeconds: session.bestLapTime ?? null,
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

/** Independent simple reference reducer; retains no source rows or per-lap arrays. */
export function reduceDashboardLaps(laps: readonly LapMeta[], request: DashboardRequest): DashboardMetricTotals {
  const totals = emptyTotals();
  for (const lap of laps) {
    if (!isDashboardOwned(lap.ownership) || !lap.gameId || (request.gameId && lap.gameId !== request.gameId)
      || !isInDashboardInterval(lap.createdAt, request.from, request.to)) continue;
    const flags = dashboardLapMetricFlags(lap.lapTime, lap.isValid, lap.invalidReason ?? null);
    totals.laps++;
    totals.sessions.add(lap.sessionId);
    const track = dashboardTrackIdentity(lap.gameId, lap.trackId);
    const car = dashboardCarIdentity(lap.gameId, lap.carId);
    if (track) totals.tracks.add(track);
    if (car) totals.cars.add(car);
    if (!flags.positive) continue;
    totals.positiveLaps++;
    totals.drivenSeconds += lap.lapTime;
    if (flags.valid) {
      totals.validLaps++;
      totals.validSeconds += lap.lapTime;
      if (isPaceLap(lap.classification)) {
        totals.paceValidLaps++;
        totals.paceValidSeconds += lap.lapTime;
        totals.bestLapSeconds = totals.bestLapSeconds === null ? lap.lapTime : Math.min(totals.bestLapSeconds, lap.lapTime);
      }
    }
  }
  return finishTotals(totals);
}

function bucketIndex(timestamp: number, buckets: readonly { from: number; to: number }[]): number {
  let low = 0;
  let high = buckets.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    const bucket = buckets[middle]!;
    if (timestamp < bucket.from) high = middle - 1;
    else if (timestamp >= bucket.to) low = middle + 1;
    else return middle;
  }
  return -1;
}

export function reduceDashboard(
  laps: readonly LapMeta[], sessions: readonly SessionMeta[], request: DashboardRequest,
  input: DashboardReductionInput = {},
): DashboardResponse {
  if (!validateDashboardRequest(request)) throw new RangeError("Invalid dashboard request");
  const coverage = input.coverage ?? { status: "complete", metadataComplete: true, mineSessions: 0, readySessions: 0, pendingSessions: 0 };
  const cardFacts: Record<GameId, { laps: number; drivenSeconds: number }> = Object.fromEntries(KNOWN_GAME_IDS.map((id) => [id, { laps: 0, drivenSeconds: 0 }])) as Record<GameId, { laps: number; drivenSeconds: number }>;
  const totals = emptyTotals();
  const buckets = calendarBounds(request).map((bucket) => ({ ...bucket, validLaps: 0, positiveLaps: 0, drivenSeconds: 0, podiums: 0 }));
  const tracks = new Map<string, EntityAccumulator>();
  const cars = new Map<string, EntityAccumulator>();
  const favouriteTracks = new Map<string, EntityAccumulator>();
  const favouriteCars = new Map<string, EntityAccumulator>();
  const consistency = new Map<number, { count: number; mean: number; m2: number; context: string | null; mismatch: boolean }>();
  const sessionFacts = new Map<number, { laps: number; best: number | null }>();
  const ownedSessions = exactOwnedSessions(sessions, request);

  for (const lap of laps) {
    if (!isDashboardOwned(lap.ownership) || !lap.gameId || !isInDashboardInterval(lap.createdAt, request.from, request.to)) continue;
    const card = cardFacts[lap.gameId];
    if (card) {
      card.laps++;
      if (finitePositive(lap.lapTime)) card.drivenSeconds += lap.lapTime;
    }
    if (request.gameId && lap.gameId !== request.gameId) continue;
    const flags = dashboardLapMetricFlags(lap.lapTime, lap.isValid, lap.invalidReason ?? null);
    totals.laps++;
    totals.sessions.add(lap.sessionId);
    const track = canonicalIdentity(lap.trackId);
    const car = canonicalIdentity(lap.carId);
    if (track) totals.tracks.add(entityKey(lap.gameId, track.key));
    if (car) totals.cars.add(entityKey(lap.gameId, car.key));
    const time = dashboardInstant(lap.createdAt);
    const day = bucketIndex(time, buckets);
    const sessionFact = sessionFacts.get(lap.sessionId) ?? { laps: 0, best: null };
    sessionFact.laps++;
    if (lap.isValid && isPaceLap(lap.classification) && finitePositive(lap.lapTime)) sessionFact.best = sessionFact.best === null ? lap.lapTime : Math.min(sessionFact.best, lap.lapTime);
    sessionFacts.set(lap.sessionId, sessionFact);

    if (flags.positive) {
      totals.positiveLaps++;
      totals.drivenSeconds += lap.lapTime;
      if (day >= 0) { buckets[day]!.positiveLaps++; buckets[day]!.drivenSeconds += lap.lapTime; }
      if (flags.valid) {
        totals.validLaps++;
        totals.validSeconds += lap.lapTime;
        if (isPaceLap(lap.classification)) {
          totals.paceValidLaps++;
          totals.paceValidSeconds += lap.lapTime;
          totals.bestLapSeconds = totals.bestLapSeconds === null ? lap.lapTime : Math.min(totals.bestLapSeconds, lap.lapTime);
        }
        if (day >= 0) buckets[day]!.validLaps++;
      }
      const trackLength = lap.trackId != null ? input.trackLengthsMeters?.[`${lap.gameId}:${lap.trackId}`] : undefined;
      if (track) {
        addEntityLap(tracks, lap, track, trackLength);
        if (flags.favouriteEligible) addEntityLap(favouriteTracks, lap, track, trackLength);
      }
      if (car) {
        addEntityLap(cars, lap, car, trackLength);
        if (flags.favouriteEligible) addEntityLap(favouriteCars, lap, car, trackLength);
      }
      if (flags.valid && isPaceLap(lap.classification)) {
        const session = ownedSessions.get(lap.sessionId);
        if (session) {
          const trackKey = dashboardTrackIdentity(lap.gameId, lap.trackId);
          const carKey = dashboardCarIdentity(lap.gameId, lap.carId);
          const context = trackKey && carKey ? JSON.stringify([lap.gameId, trackKey, carKey]) : null;
          const state = consistency.get(lap.sessionId) ?? { count: 0, mean: 0, m2: 0, context, mismatch: false };
          if (state.context !== context || !context) state.mismatch = true;
          state.count++;
          const delta = lap.lapTime - state.mean;
          state.mean += delta / state.count;
          state.m2 += delta * (lap.lapTime - state.mean);
          consistency.set(lap.sessionId, state);
        }
      }
    }
  }

  for (const session of ownedSessions.values()) {
    if (!session.gameId) continue;
    for (const field of ["track", "car"] as const) {
      const identity = fieldIdentity(session, field);
      const aggregate = identity && (field === "track" ? favouriteTracks : favouriteCars).get(entityKey(session.gameId, identity.key));
      aggregate?.sessionIds.add(session.id);
    }
  }
  let first = 0, second = 0, third = 0;
  let podiumEvidence = false;
  for (const session of ownedSessions.values()) {
    const position = session.finishingPosition;
    if (session.resultOutcomeStatus !== "confirmed" || session.resultClassification !== "finished"
      || !session.sessionType?.trim().toLowerCase().startsWith("race")
      || typeof position !== "number" || !Number.isFinite(position) || !Number.isInteger(position) || position <= 0) continue;
    podiumEvidence = true;
    if (position === 1) first++;
    else if (position === 2) second++;
    else if (position === 3) third++;
    const day = bucketIndex(dashboardInstant(session.createdAt), buckets);
    if (day >= 0 && position <= 3) buckets[day]!.podiums++;
    for (const field of ["track", "car"] as const) {
      const identity = fieldIdentity(session, field);
      const aggregate = identity && (field === "track" ? favouriteTracks : favouriteCars).get(entityKey(session.gameId!, identity.key));
      if (!aggregate) continue;
      aggregate.hasPodiumEvidence = true;
      if (position <= 3) aggregate.podiums++;
    }
  }

  const deviations: number[] = [];
  for (const value of consistency.values()) {
    if (value.count < 2 || value.mismatch || value.context === null) continue;
    const variance = value.m2 / value.count;
    if (!Number.isFinite(value.mean) || !Number.isFinite(value.m2) || !Number.isFinite(variance)) {
      throw new RangeError("Non-finite dashboard consistency variance");
    }
    // Only absorb floating-point roundoff; materially negative variance signals corrupt state.
    const tolerance = Number.EPSILON * Math.max(1, value.mean * value.mean) * value.count * 16;
    if (!Number.isFinite(tolerance)) throw new RangeError("Non-finite dashboard consistency tolerance");
    if (variance < -tolerance) throw new RangeError("Negative dashboard consistency variance");
    const deviation = Math.sqrt(variance < 0 ? 0 : variance);
    if (!Number.isFinite(deviation)) throw new RangeError("Non-finite dashboard consistency deviation");
    deviations.push(deviation);
  }
  const consistencySummary = summariseConsistency(deviations);

  const typeSeconds: Record<DashboardSessionType, number> = { practice: 0, qualifying: 0, race: 0, unknown: 0 };
  let sessionsWithDuration = 0;
  let sessionsWithoutDuration = 0;
  for (const session of ownedSessions.values()) {
    const duration = session.elapsedSeconds;
    if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0) {
      sessionsWithoutDuration++;
      continue;
    }
    sessionsWithDuration++;
    typeSeconds[classifySessionType(session.sessionType)] += duration;
  }
  const durationTotal = Object.values(typeSeconds).reduce((sum, duration) => sum + duration, 0);
  const sessionTypeShares = (Object.entries(typeSeconds) as Array<[DashboardSessionType, number]>).map(([kind, seconds]) => ({ kind, seconds, share: durationTotal ? seconds / durationTotal : 0 }));

  const rankedTracks = [...tracks.values()].sort((a, b) => b.seconds - a.seconds || a.gameId.localeCompare(b.gameId) || a.identity.localeCompare(b.identity));
  const totalTrackSeconds = rankedTracks.reduce((sum, entity) => sum + entity.seconds, 0);
  const otherTracks = rankedTracks.slice(5);
  const favorite = (entities: Map<string, EntityAccumulator>): DashboardFavourite | null => {
    let winner: EntityAccumulator | undefined;
    for (const entity of entities.values()) {
      if (!winner || entity.seconds > winner.seconds || (entity.seconds === winner.seconds
        && (entity.laps > winner.laps || (entity.laps === winner.laps
          && (entity.gameId.localeCompare(winner.gameId) < 0
            || (entity.gameId === winner.gameId && entity.identity.localeCompare(winner.identity) < 0)))))) winner = entity;
    }
    return winner ? {
      gameId: winner.gameId, identity: winner.identity, nativeId: winner.display,
      seconds: winner.seconds, laps: winner.laps, sessions: winner.sessionIds.size,
      distanceMeters: winner.hasDistance ? winner.distanceMeters : null, distanceLaps: winner.distanceLaps,
      podiums: winner.hasPodiumEvidence ? winner.podiums : null,
    } : null;
  };
  const recentSessions = selectDashboardRecentSessions(sessions, request, {
    carNames: input.carNames, trackNames: input.trackNames,
  }).map((session) => {
    const facts = sessionFacts.get(session.id);
    return { ...session, lapCount: session.lapCount || facts?.laps || 0, bestLapSeconds: session.bestLapSeconds ?? facts?.best ?? null };
  });
  const calendar: DashboardCalendarBucket[] = buckets.map((bucket) => ({
    day: bucket.day, from: new Date(bucket.from).toISOString(), to: new Date(bucket.to).toISOString(),
    validLaps: bucket.validLaps, positiveLaps: bucket.positiveLaps,
    cleanRate: bucket.positiveLaps ? bucket.validLaps / bucket.positiveLaps : null,
    drivenSeconds: bucket.drivenSeconds, podiums: bucket.podiums,
  }));
  const cards = Object.fromEntries(KNOWN_GAME_IDS.map((gameId) => [gameId, cardFacts[gameId]])) as Record<GameId, DashboardCardTotal>;
  const trackDistribution: DashboardDistribution = {
    totalSeconds: totalTrackSeconds,
    topFive: rankedTracks.slice(0, 5).map((entity) => ({
      gameId: entity.gameId, identity: entity.identity,
      seconds: entity.seconds, share: totalTrackSeconds ? entity.seconds / totalTrackSeconds : 0,
    })),
    othersSeconds: otherTracks.reduce((sum, entity) => sum + entity.seconds, 0),
    othersShare: totalTrackSeconds ? otherTracks.reduce((sum, entity) => sum + entity.seconds, 0) / totalTrackSeconds : 0,
    othersCount: otherTracks.length,
  };
  return {
    request, revision: input.revision ?? 0, coverage, cards, totals: finishTotals(totals), calendar,
    trackDistribution, favouriteTrack: favorite(favouriteTracks), favouriteCar: favorite(favouriteCars),
    consistency: consistencySummary,
    sessionTypes: {
      shares: sessionTypeShares, totalSeconds: durationTotal, unknownSeconds: typeSeconds.unknown,
      unknownShare: durationTotal ? typeSeconds.unknown / durationTotal : 0,
      sessionsWithDuration, sessionsWithoutDuration,
      durationCoverage: sessionsWithDuration === 0 ? "unavailable" : sessionsWithoutDuration > 0 ? "partial" : "complete",
    },
    podiums: { total: first + second + third, first, second, third, available: podiumEvidence },
    recentSessions, latestRecapSessionId: recentSessions[0]?.id ?? null,
  };
}
