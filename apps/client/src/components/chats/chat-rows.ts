import { daysAgo } from "@/components/logbook/derive";
import { midSentence } from "@/components/logbook/format";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { getGame } from "@raceiq/shared/games/registry";
import type { ChatRow } from "@raceiq/shared/integrations/ai/chat-list";
import { linkOptions } from "@tanstack/react-router";

export type ChatFilter = "all" | ChatRow["type"];

export function chatSubject({ type, laps, tune }: ChatRow): string {
  if (type === "tune") return tune?.name ?? "";
  if (laps.length === 0) return type === "compare" ? m.chats_laps_deleted() : m.chats_lap_deleted();
  if (type === "analyse") return m.analyse_lap_number({ lap: String(laps[0].lapNumber) });
  if (laps.length === 1) return m.chats_lap_and_deleted({ lap: String(laps[0].lapNumber) });
  return m.chats_two_laps({ first: String(laps[0].lapNumber), second: String(laps[1].lapNumber) });
}

export function chatCars({ laps, tune }: ChatRow): string[] {
  return [...new Set(tune ? [tune.carName] : laps.map((lap) => lap.carName))].filter(Boolean);
}

function chatPlace(row: ChatRow): string {
  const subject = chatSubject(row);
  if (!row.trackName) return subject;
  return [row.trackName, row.type === "tune" ? subject : midSentence(subject)].filter(Boolean).join(", ");
}

export const chatTitle = (row: ChatRow) => row.question ?? chatPlace(row);
export const chatDetail = (row: ChatRow) => (row.question ? chatPlace(row) : chatCars(row).join(", "));

export function chatTrackId({ laps, tune }: ChatRow): string | null {
  return laps[0]?.trackId || tune?.trackId || null;
}

export function filterChats(rows: readonly ChatRow[], filter: ChatFilter, search: string): ChatRow[] {
  const words = search.toLowerCase().split(/\s+/);
  return rows.filter((row) => {
    if (filter !== "all" && row.type !== filter) return false;
    const text = [row.question, row.trackName, chatSubject(row), ...chatCars(row), ...row.laps.map((lap) => formatLapTime(lap.lapTime))].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

function dayLabel(updatedAt: Date, now: Date): string {
  const days = daysAgo(updatedAt.toISOString(), now);
  if (days === 0) return m.home_period_today();
  if (days === 1) return m.logbook_yesterday();
  return updatedAt.toLocaleDateString(getLocale(), {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: updatedAt.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}

/** `rows` must be newest first. */
export function groupByDay(rows: readonly ChatRow[], now: Date): { day: string; rows: ChatRow[] }[] {
  const groups: { day: string; rows: ChatRow[] }[] = [];
  for (const row of rows) {
    const day = dayLabel(parseUtcTimestamp(row.updatedAt), now);
    const last = groups.at(-1);
    if (last?.day === day) last.rows.push(row);
    else groups.push({ day, rows: [row] });
  }
  return groups;
}

/** Where the chat was held, or null while that place cannot be opened. */
export function chatOrigin({ type, laps, tune }: ChatRow) {
  if (type === "tune") {
    return tune ? linkOptions({ to: "/$gameid/experiments/$experimentId", params: { gameid: getGame(tune.gameId).routePrefix, experimentId: String(tune.id) } }) : null;
  }
  if (laps.length !== (type === "compare" ? 2 : 1) || laps.some((lap) => lap.processing?.state !== "ready")) return null;
  const [a, b] = laps;
  const gameid = getGame(a.gameId).routePrefix;
  if (type === "analyse") return a.sessionId == null ? null : linkOptions({ to: "/$gameid/sessions/$sessionId/replay/$lapId", params: { gameid, sessionId: String(a.sessionId), lapId: String(a.id) }, search: { ai: 1 } });
  return linkOptions({ to: "/$gameid/compare", params: { gameid }, search: { track: a.trackId ?? b.trackId, carA: a.carId, carB: b.carId, lapA: a.id, lapB: b.id, ai: 1 } });
}
