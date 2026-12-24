import type { LapMeta, RacingIdentityFields, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import type { LapSortKey, SessionsActivity, SessionsTab, SortDir, SortKey } from "./types";
import type { SessionNames } from "../contracts";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { hasRecordedLaps, type SessionEvent } from "./events";

export const PAGE_SIZE = 25;

export function normalize(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

export function fuzzyToken(token: string, field: string): boolean {
  return normalize(field).includes(normalize(token));
}


export function sessionTrackName(session: RacingIdentityFields & { gameId?: string }, names: SessionNames): string {
  if (session.trackId != null) return names.trackNames[session.trackId] ?? session.trackId;
  return "";
}

export function sessionCarName(session: RacingIdentityFields & { gameId?: string }, names: SessionNames): string {
  if (session.carId != null) return names.carNames[session.carId] ?? session.carId;
  return "";
}

export function groupLapsBySession(laps: LapMeta[]): Map<number, LapMeta[]> {
  const grouped = new Map<number, LapMeta[]>();
  for (const lap of laps) {
    const sessionLaps = grouped.get(lap.sessionId) ?? [];
    sessionLaps.push(lap);
    grouped.set(lap.sessionId, sessionLaps);
  }
  return grouped;
}

/**
 * One row of the Sessions list. An AC EVO free-roam visit is no session to the driver: each of its laps is an
 * independent route run (a Time Attack, a sprint race, or an attempt that matched no route) and gets its own row.
 */
export type SessionRow =
  | { kind: "session"; session: SessionMeta }
  | { kind: "run"; session: SessionMeta; lap: LapMeta };

export function sessionRowKey(row: SessionRow): string {
  return row.kind === "session" ? `session-${row.session.id}` : `run-${row.lap.id}`;
}

/** Expand free-roam visits into one row per run; a visit whose laps are not loaded stays one session row. */
export function buildSessionRows(sessions: readonly SessionMeta[], lapsBySession: ReadonlyMap<number, readonly LapMeta[]>): SessionRow[] {
  return sessions.flatMap((session): SessionRow[] => {
    const laps = session.freeRoam ? lapsBySession.get(session.id) ?? [] : [];
    return laps.length > 0 ? laps.map((lap) => ({ kind: "run", session, lap })) : [{ kind: "session", session }];
  });
}

/** The run row's activity, or `circuits` for a session row; a free-roam attempt with no route has none. */
function sessionRowActivity(row: SessionRow): Exclude<SessionsActivity, "all"> | null {
  if (row.kind === "session") return row.session.freeRoam ? null : "circuits";
  return row.lap.freeRoamRun?.kind ?? null;
}

function rowTrackName(row: SessionRow, names: SessionNames): string {
  const track = sessionTrackName(row.session, names);
  return row.kind === "run" && row.lap.freeRoamRun ? `${row.lap.freeRoamRun.routeName} ${track}` : track;
}

export function sortSessionRows(rows: SessionRow[], sortKey: SortKey, sortDir: SortDir, names: SessionNames): SessionRow[] {
  return [...rows].sort((a, b) => {
    let valueA: string | number;
    let valueB: string | number;
    switch (sortKey) {
      case "date": valueA = parseUtcTimestamp(rowCreatedAt(a)).getTime(); valueB = parseUtcTimestamp(rowCreatedAt(b)).getTime(); break;
      case "track": valueA = rowTrackName(a, names); valueB = rowTrackName(b, names); break;
      case "car": valueA = sessionCarName(a.session, names); valueB = sessionCarName(b.session, names); break;
      case "laps": valueA = rowLapCount(a); valueB = rowLapCount(b); break;
      case "best": valueA = rowBestTime(a); valueB = rowBestTime(b); break;
      case "type": valueA = rowType(a); valueB = rowType(b); break;
      case "result": {
        const positionA = a.kind === "session" ? a.session.finishingPosition : null;
        const positionB = b.kind === "session" ? b.session.finishingPosition : null;
        if (positionA == null) return positionB == null ? 0 : 1;
        if (positionB == null) return -1;
        valueA = positionA;
        valueB = positionB;
        break;
      }
      default: return 0;
    }
    if (typeof valueA === "string") {
      const comparison = valueA.localeCompare(valueB as string);
      return sortDir === "asc" ? comparison : -comparison;
    }
    return sortDir === "asc" ? valueA - (valueB as number) : (valueB as number) - valueA;
  });
}

const rowCreatedAt = (row: SessionRow) => row.kind === "run" ? row.lap.createdAt : row.session.createdAt;
const rowLapCount = (row: SessionRow) => row.kind === "run" ? 1 : row.session.lapCount ?? 0;
const rowBestTime = (row: SessionRow) => row.kind === "run" ? (row.lap.isValid ? row.lap.lapTime : Infinity) : row.session.bestLapTime || Infinity;
/** A run's type is its activity; a free-roam attempt with no route keeps its session's type. */
export const rowType = (row: SessionRow) => (row.kind === "run" ? row.lap.freeRoamRun?.kind : undefined) ?? row.session.sessionType ?? "";

export function filterSessionRows(rows: SessionRow[], search: string, tab: SessionsTab, names: SessionNames, favoriteOnly = false, activity: SessionsActivity = "all"): SessionRow[] {
  const query = search.toLowerCase().trim();
  const tokens = query.split(/\s+/).filter(Boolean);
  return rows.filter((row) => {
    const { session } = row;
    if ((session.ownership ?? "mine") !== tab) return false;
    if (activity !== "all" && sessionRowActivity(row) !== activity) return false;
    if (favoriteOnly && !(row.kind === "run" ? row.lap.isFavorite : session.isFavorite)) return false;
    if (!tokens.length) return true;
    const track = rowTrackName(row, names).toLowerCase();
    const car = sessionCarName(session, names).toLowerCase();
    const notes = ((row.kind === "run" ? row.lap.notes : session.notes) ?? "").toLowerCase();
    return tokens.every((token) => fuzzyToken(token, track) || fuzzyToken(token, car) || fuzzyToken(token, notes));
  });
}

export function isEmptySessionRow(row: SessionRow, lapsBySession: ReadonlyMap<number, readonly LapMeta[]>): boolean {
  return row.kind === "session" && row.session.processing.state === "ready" && !hasRecordedLaps(row.session, lapsBySession.get(row.session.id));
}

/** The Events view lists events, plus AC EVO free-roam runs, which belong to no event. */
export type SessionListItem = { kind: "event"; event: SessionEvent } | Extract<SessionRow, { kind: "run" }>;

/** An event is listed when any of its recordings passed the row filters, so filtering never splits an event. */
export function buildEventItems(events: readonly SessionEvent[], filteredRows: readonly SessionRow[], sortKey: SortKey, names: SessionNames): SessionListItem[] {
  const listedSessions = new Set<number>();
  const items: SessionListItem[] = [];
  for (const row of filteredRows) {
    if (row.kind === "run") items.push(row);
    else listedSessions.add(row.session.id);
  }
  for (const event of events) if (event.sessions.some((session) => listedSessions.has(session.id))) items.push({ kind: "event", event });
  const newestFirst = (a: SessionListItem, b: SessionListItem) => itemStartedAt(b) - itemStartedAt(a) || itemId(b) - itemId(a);
  if (sortKey === "track") {
    return items.sort((a, b) => itemTrackName(a, names).localeCompare(itemTrackName(b, names)) || newestFirst(a, b));
  }
  if (sortKey === "best") {
    return items.sort((a, b) => {
      const bestA = itemBestTime(a);
      const bestB = itemBestTime(b);
      if (bestA === null || bestB === null) return Number(bestA === null) - Number(bestB === null) || newestFirst(a, b);
      return bestA - bestB || newestFirst(a, b);
    });
  }
  return items.sort(newestFirst);
}

const itemId = (item: SessionListItem) => item.kind === "event" ? item.event.id : item.lap.id;
const itemStartedAt = (item: SessionListItem) => parseUtcTimestamp(item.kind === "event" ? item.event.sessions[0]!.createdAt : item.lap.createdAt).getTime();
const itemTrackName = (item: SessionListItem, names: SessionNames) => item.kind === "event" ? sessionTrackName(item.event.sessions[0]!, names) : rowTrackName(item, names);
function itemBestTime(item: SessionListItem): number | null {
  if (item.kind === "run") return item.lap.isValid ? item.lap.lapTime : null;
  return item.event.stages.reduce<number | null>((best, { bestRun }) => bestRun.bestLapTime !== null && (best === null || bestRun.bestLapTime < best) ? bestRun.bestLapTime : best, null);
}

export function paginateSessions<T>(rows: T[], page: number, pageSize = PAGE_SIZE): { items: T[]; totalPages: number } {
  return { items: rows.slice(page * pageSize, (page + 1) * pageSize), totalPages: Math.max(1, Math.ceil(rows.length / pageSize)) };
}

export function sortLaps(laps: LapMeta[], sortKey: LapSortKey, sortDir: SortDir): LapMeta[] {
  return [...laps].sort((a, b) => {
    let comparison: number;
    if (typeof sortKey === "number") {
      const aTime = a.sectorTimes?.[sortKey] ?? 0;
      const bTime = b.sectorTimes?.[sortKey] ?? 0;
      if (aTime <= 0 || bTime <= 0) return (aTime <= 0 ? 1 : 0) - (bTime <= 0 ? 1 : 0);
      comparison = aTime - bTime;
    } else if (sortKey === "notes") {
      comparison = (a.notes ?? "").localeCompare(b.notes ?? "");
    } else {
      comparison = sortKey === "lap" ? a.lapNumber - b.lapNumber : a.lapTime - b.lapTime;
    }
    return sortDir === "asc" ? comparison : -comparison;
  });
}
export function selectionIncludesMotec(selection: { lapIds?: readonly number[]; sessionIds?: readonly number[] }, sessions: readonly SessionMeta[], laps: readonly LapMeta[]): boolean {
  const sessionIds = new Set(selection.sessionIds ?? []);
  const lapIds = new Set(selection.lapIds ?? []);
  for (const lap of laps) if (lapIds.has(lap.id)) sessionIds.add(lap.sessionId);
  return sessions.some((session) => sessionIds.has(session.id) && session.source === "motec");
}
