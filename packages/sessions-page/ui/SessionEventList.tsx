import type { GameId } from "@raceiq/shared/games/ids";
import type { SessionEventBoundary, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import type { SessionNames } from "../contracts";
import { findOpenRun, type SessionRun } from "./events";
import { sessionRowKey, type SessionListItem } from "./helpers";
import { useSessionsPageHost } from "./host";
import { SessionEventCard } from "./SessionEventCard";
import type { LapTableControls } from "./SessionLapPanel";
import { SessionRunCard } from "./SessionRunRow";

export type SessionEventListProps = {
  items: SessionListItem[];
  names: SessionNames;
  records: ReadonlyMap<string, number>;
  isLoading: boolean;
  sessionsError: boolean;
  emptyMessage: string;
  gameId: GameId | null;
  /** Highlights the first event as the latest drive. */
  highlightFirst: boolean;
  openSessionId: number | undefined;
  setOpenSessionId: (id: number | undefined) => void;
  selectedSessions: Set<number>;
  toggleRunSelection: (run: SessionRun) => void;
  lapTable: LapTableControls;
  saveSessionNotes: (id: number, notes: string) => void;
  analyseSession: (session: SessionMeta) => void;
  changeBoundary: (sessionId: number, boundary: SessionEventBoundary) => void;
};

export function SessionEventList({ items, names, isLoading, sessionsError, emptyMessage, highlightFirst, openSessionId, lapTable, ...card }: SessionEventListProps) {
  const { m } = useSessionsPageHost();
  if (sessionsError) return null;
  if (isLoading || items.length === 0) return <div className="px-3 py-8 text-center text-app-text/90">{isLoading ? m.common_loading() : emptyMessage}</div>;
  return (
    <div className="flex flex-col gap-3">
      {items.map((item, index) => item.kind === "event" ? (
        <SessionEventCard key={`event-${item.event.id}`} {...card} event={item.event} open={findOpenRun(item.event, openSessionId)} names={names} highlighted={highlightFirst && index === 0} lapTable={lapTable} />
      ) : (
        <SessionRunCard key={sessionRowKey(item)} session={item.session} lap={item.lap} names={names} selected={lapTable.selectedLaps.has(item.lap.id)} toggleLapSelection={lapTable.toggleLapSelection} refreshProcessingStatus={lapTable.refreshProcessingStatus} />
      ))}
    </div>
  );
}
