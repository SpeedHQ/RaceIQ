import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import { MOTEC_SESSION_SOURCE } from "@raceiq/shared/integrations/motec";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";

export type SessionStageKind = "practice" | "qualifying" | "race" | "other";

/** One attempt at a stage. Reconnects during the attempt add recordings to the same run. */
export interface SessionRun {
  sessions: SessionMeta[];
  laps: LapMeta[];
  bestLapTime: number | null;
}

export interface SessionStage {
  kind: SessionStageKind;
  runs: SessionRun[];
  bestRun: SessionRun;
}

export interface SessionEvent {
  id: number;
  sessions: SessionMeta[];
  stages: SessionStage[];
  canMergeWithPrevious: boolean;
}

const MAX_GAP_MS = 30 * 60_000;
const NEW_RACE_AFTER_LAPS = 3;
const STAGE_ORDER = { practice: 1, qualifying: 2, race: 3, other: 0 } satisfies Record<SessionStageKind, number>;

export function sessionStageKind(type: string | null | undefined): SessionStageKind {
  const normalized = type?.trim().toLowerCase() ?? "";
  if (normalized.includes("practice") || normalized === "test-day" || normalized === "warmup") return "practice";
  if (normalized.includes("qual") || normalized.includes("shootout") || normalized.includes("superpole")) return "qualifying";
  if (normalized.startsWith("race")) return "race";
  return "other";
}

/** A warm-up runs between qualifying and the race, so it must not count as going back to practice. */
function stageOrder(session: SessionMeta): number {
  return session.sessionType?.trim().toLowerCase() === "warmup" ? STAGE_ORDER.qualifying : STAGE_ORDER[sessionStageKind(session.sessionType)];
}

function isCompletedLap(lap: LapMeta): boolean {
  return lap.lapTime > 0 && !lap.invalidReason?.startsWith("incomplete");
}

export function fastestPaceLap(laps: readonly LapMeta[]): LapMeta | null {
  let fastest: LapMeta | null = null;
  for (const lap of laps) {
    if (lap.isValid && lap.lapTime > 0 && isPaceLap(lap.classification) && (!fastest || lap.lapTime < fastest.lapTime)) fastest = lap;
  }
  return fastest;
}

export function hasRecordedLaps(session: SessionMeta, laps: readonly LapMeta[] | undefined): boolean {
  return (session.lapCount ?? 0) > 0 || (laps?.length ?? 0) > 0;
}

function isGroupable(session: SessionMeta, laps: readonly LapMeta[]): boolean {
  return session.source !== MOTEC_SESSION_SOURCE && !session.freeRoam && sessionStageKind(session.sessionType) !== "other"
    && (session.processing.state !== "ready" || hasRecordedLaps(session, laps));
}

type Recording = { session: SessionMeta; laps: LapMeta[]; startedAt: number; endedAt: number };

function toRecording(session: SessionMeta, laps: readonly LapMeta[] = []): Recording {
  const startedAt = parseUtcTimestamp(session.createdAt).getTime();
  return {
    session,
    laps: [...laps].sort((a, b) => a.lapNumber - b.lapNumber || a.id - b.id),
    startedAt,
    endedAt: laps.reduce((latest, lap) => Math.max(latest, parseUtcTimestamp(lap.createdAt).getTime()), startedAt),
  };
}

function isReconnect(previous: Recording, next: Recording): boolean {
  const lastLap = previous.laps.at(-1);
  const firstLap = next.laps[0];
  return sessionStageKind(previous.session.sessionType) === sessionStageKind(next.session.sessionType)
    && stageOrder(previous.session) === stageOrder(next.session) && lastLap !== undefined && firstLap !== undefined
    && firstLap.lapNumber > 1 && firstLap.lapNumber >= lastLap.lapNumber;
}

type EventDraft = { runs: Recording[][]; endedAt: number; sourceEventId: string | null; canMergeWithPrevious: boolean };

function joinsEvent(event: EventDraft, next: Recording): boolean {
  const run = event.runs.at(-1)!;
  const previous = run.at(-1)!;
  const { session } = next;
  if (session.eventBoundary === "start") return false;
  if (session.eventBoundary === "join" && previous.session.trackId === session.trackId) return true;
  if (session.sourceEventId && event.sourceEventId) return session.sourceEventId === event.sourceEventId;
  if (previous.session.trackId !== session.trackId || previous.session.carId !== session.carId) return false;
  if (next.startedAt - event.endedAt > MAX_GAP_MS) return false;
  if (stageOrder(session) < stageOrder(previous.session)) return false;
  const isRaceAfterRace = sessionStageKind(session.sessionType) === "race" && sessionStageKind(previous.session.sessionType) === "race";
  if (!isRaceAfterRace || isReconnect(previous, next)) return true;
  return run.flatMap((recording) => recording.laps).filter(isCompletedLap).length < NEW_RACE_AFTER_LAPS;
}

function toRun(recordings: Recording[]): SessionRun {
  const laps = recordings.flatMap((recording) => recording.laps);
  const stored = laps.length === 0 ? recordings[0]!.session.bestLapTime : undefined;
  return { sessions: recordings.map((recording) => recording.session), laps, bestLapTime: fastestPaceLap(laps)?.lapTime ?? (stored || null) };
}

function pickBestRun(runs: SessionRun[]): SessionRun {
  return runs.reduce((best, run) => {
    const difference = (run.bestLapTime ?? Infinity) - (best.bestLapTime ?? Infinity);
    if (difference < 0) return run;
    return (difference > 0 || run.laps.length <= best.laps.length) ? best : run;
  });
}

function toEvent({ runs, canMergeWithPrevious }: EventDraft): SessionEvent {
  const byKind = new Map<SessionStageKind, SessionRun[]>();
  for (const recordings of runs) {
    const kind = sessionStageKind(recordings[0]!.session.sessionType);
    byKind.set(kind, [...(byKind.get(kind) ?? []), toRun(recordings)]);
  }
  const sessions = runs.flat().map((recording) => recording.session);
  return {
    id: sessions[0]!.id,
    sessions,
    canMergeWithPrevious,
    stages: [...byKind]
      .sort(([a], [b]) => STAGE_ORDER[a] - STAGE_ORDER[b])
      .map(([kind, stageRuns]) => ({ kind, runs: stageRuns, bestRun: pickBestRun(stageRuns) })),
  };
}

/** Group recordings into events, oldest first. The rules are defined in docs/plans/session-events-contract.md. */
export function buildSessionEvents(sessions: readonly SessionMeta[], lapsBySession: ReadonlyMap<number, readonly LapMeta[]>): SessionEvent[] {
  const recordings = sessions
    .map((session) => toRecording(session, lapsBySession.get(session.id)))
    .sort((a, b) => a.startedAt - b.startedAt || a.session.id - b.session.id);
  const drafts: EventDraft[] = [];
  const openEvents = new Map<string, EventDraft>();
  for (const recording of recordings) {
    if (!isGroupable(recording.session, recording.laps)) {
      drafts.push({ runs: [[recording]], endedAt: recording.endedAt, sourceEventId: null, canMergeWithPrevious: false });
      continue;
    }
    const partition = `${recording.session.gameId ?? ""}:${recording.session.ownership ?? "mine"}`;
    const open = openEvents.get(partition);
    if (!open || !joinsEvent(open, recording)) {
      const draft = {
        runs: [[recording]],
        endedAt: recording.endedAt,
        sourceEventId: recording.session.sourceEventId ?? null,
        canMergeWithPrevious: open?.runs.at(-1)?.at(-1)?.session.trackId === recording.session.trackId,
      };
      drafts.push(draft);
      openEvents.set(partition, draft);
      continue;
    }
    const run = open.runs.at(-1)!;
    if (isReconnect(run.at(-1)!, recording)) run.push(recording);
    else open.runs.push([recording]);
    open.sourceEventId = recording.session.sourceEventId ?? open.sourceEventId;
    open.endedAt = Math.max(open.endedAt, recording.endedAt);
  }
  return drafts.map(toEvent);
}

/** The recording that Analyse opens: the one holding the best lap, otherwise the one with the most laps. */
export function analysisSession(run: SessionRun): SessionMeta {
  const fastest = fastestPaceLap(run.laps);
  if (fastest) return run.sessions.find((session) => session.id === fastest.sessionId) ?? run.sessions[0]!;
  const lapCount = (session: SessionMeta) => run.laps.filter((lap) => lap.sessionId === session.id).length;
  return run.sessions.reduce((most, session) => (lapCount(session) > lapCount(most) ? session : most));
}

export function isRunBlocked(run: SessionRun): boolean {
  return run.sessions.every((session) => session.processing.state !== "ready");
}

export function findOpenRun(event: SessionEvent, sessionId: number | undefined): { stage: SessionStage; run: SessionRun } | null {
  if (sessionId === undefined) return null;
  for (const stage of event.stages) {
    const run = stage.runs.find((candidate) => candidate.sessions.some((session) => session.id === sessionId));
    if (run) return { stage, run };
  }
  return null;
}

/** What a lap time is compared on: the circuit, or one route of a free-roam map; an attempt with no route has none. */
export function lapRecordKey(lap: LapMeta, session?: SessionMeta): string | undefined {
  if (lap.freeRoamRun) return `${lap.trackId}/${lap.freeRoamRun.routeId}`;
  return session?.freeRoam ? undefined : lap.trackId;
}

/** Fastest valid pace lap per circuit or free-roam route across the driver's own sessions. */
export function trackRecords(laps: readonly LapMeta[]): Map<string, number> {
  const records = new Map<string, number>();
  for (const lap of laps) {
    if ((lap.ownership ?? "mine") !== "mine" || !lap.isValid || lap.lapTime <= 0 || !isPaceLap(lap.classification)) continue;
    const key = lapRecordKey(lap)!;
    records.set(key, Math.min(records.get(key) ?? Infinity, lap.lapTime));
  }
  return records;
}
