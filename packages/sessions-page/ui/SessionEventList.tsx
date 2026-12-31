import type { GameId } from "@raceiq/shared/games/ids";
import type { SessionEventBoundary, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import type { CSSProperties, ReactNode } from "react";
import type { SessionNames } from "../contracts";
import { findOpenRun, type SessionRun } from "./events";
import type { SessionListItem } from "./helpers";
import { m } from "@raceiq/client-platform/messages";
import { SessionEventCard } from "./SessionEventCard";
import { SessionFocusCard } from "./SessionFocusCard";
import type { LapTableControls } from "./SessionLapPanel";
import { SessionRunCard } from "./SessionRunRow";
import { SessionsEmpty, type SessionsEmptyState } from "./SessionsEmpty";
import type { StintTable } from "./types";
import { listItemKey, useSelectedItem, type CardSelection } from "./useSelectedItem";

export type SessionEventListProps = {
  items: SessionListItem[];
  names: SessionNames;
  records: ReadonlyMap<string, number>;
  isLoading: boolean;
  sessionsError: boolean;
  empty: SessionsEmptyState;
  gameId: GameId | null;
  StintTable: StintTable;
  /** Shows the selected item in full beside the list. */
  isSplit: boolean;
  /** Height above the list in pixels; the selected item fills the rest of the workspace. */
  headHeight: number;
  /** Ends the list column, so the selected item stays in view down to the end of the page. */
  pager: ReactNode;
  openSessionId: number | undefined;
  setOpenSessionId: (id: number | undefined) => void;
  selectedSessions: Set<number>;
  toggleRunSelection: (run: SessionRun) => void;
  lapTable: LapTableControls;
  saveSessionNotes: (id: number, notes: string) => void;
  analyseSession: (session: SessionMeta) => void;
  changeBoundary: (sessionId: number, boundary: SessionEventBoundary) => void;
};

export function SessionEventList({ items, names, isLoading, sessionsError, empty, isSplit, headHeight, pager, openSessionId, lapTable, StintTable, ...card }: SessionEventListProps) {
  const { selected, select } = useSelectedItem(items, openSessionId);
  if (sessionsError) return null;
  if (isLoading) return <div className="ses-empty">{m.common_loading()}</div>;
  if (!selected) return <SessionsEmpty {...empty} />;
  const choose = (item: SessionListItem) => {
    select(item);
    if (isSplit && item !== selected && openSessionId !== undefined) card.setOpenSessionId(undefined);
  };
  const selection = (item: SessionListItem): CardSelection => ({
    "aria-current": isSplit && item === selected ? "true" : undefined,
    onClickCapture: () => choose(item),
    onFocusCapture: () => choose(item),
  });
  return (
    <div className="ses-events" data-split={isSplit ? "" : undefined} style={{ "--ses-head-height": `${headHeight}px` } as CSSProperties}>
      {isSplit && <SessionFocusCard key={listItemKey(selected)} item={selected} names={names} records={card.records} gameId={card.gameId} StintTable={StintTable} openSessionId={openSessionId} lapTable={lapTable} setOpenSessionId={card.setOpenSessionId} saveSessionNotes={card.saveSessionNotes} analyseSession={card.analyseSession} changeBoundary={card.changeBoundary} />}
      <div className="ses-cards">
        {items.map((item) => item.kind === "event" ? (
          <SessionEventCard key={listItemKey(item)} {...card} isSplit={isSplit} event={item.event} open={findOpenRun(item.event, openSessionId)} names={names} selection={selection(item)} lapTable={lapTable} />
        ) : (
          <SessionRunCard key={listItemKey(item)} session={item.session} lap={item.lap} names={names} records={card.records} isSplit={isSplit} selection={selection(item)} lapTable={lapTable} />
        ))}
        {pager}
      </div>
    </div>
  );
}
