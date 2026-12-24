import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { Dispatch, SetStateAction } from "react";
import type { SessionListItem, SessionRow } from "./helpers";
import { useSessionsPageHost } from "./host";
import type { SessionsView } from "./types";

export type SelectAllProps = {
  /** The items on the current page. */
  items: readonly (SessionRow | SessionListItem)[];
  lapsBySession: ReadonlyMap<number, LapMeta[]>;
  selectedSessions: ReadonlySet<number>;
  setSelectedSessions: Dispatch<SetStateAction<Set<number>>>;
  selectedLaps: ReadonlySet<number>;
  setSelectedLaps: Dispatch<SetStateAction<Set<number>>>;
};

function itemSessions(item: SessionRow | SessionListItem) {
  if (item.kind === "event") return item.event.sessions;
  return item.kind === "session" ? [item.session] : [];
}

const withIds = (ids: number[], select: boolean) => (previous: Set<number>) => {
  const next = new Set(previous);
  for (const id of ids) {
    if (select) next.add(id);
    else next.delete(id);
  }
  return next;
};

type PageSelectAllProps = Omit<SelectAllProps, "items"> & {
  view: SessionsView;
  pageEvents: readonly SessionListItem[];
  pageItems: readonly SessionRow[];
  isLoading: boolean;
  sessionsError: boolean;
};

export function PageSelectAll({ view, pageEvents, pageItems, isLoading, sessionsError, ...selection }: PageSelectAllProps) {
  const { m } = useSessionsPageHost();
  const items = view === "events" ? pageEvents : pageItems;
  if (isLoading || sessionsError || items.length === 0) return null;
  return <label className="ses-all" data-view={view}><SelectAll items={items} {...selection} /><span aria-hidden="true">{m.tunes_select_all()}</span></label>;
}

export function SelectAll({ items, lapsBySession, selectedSessions, setSelectedSessions, selectedLaps, setSelectedLaps }: SelectAllProps) {
  const { m } = useSessionsPageHost();
  const sessionIds = items.flatMap(itemSessions).map((session) => session.id);
  const lapIds = [
    ...sessionIds.flatMap((id) => lapsBySession.get(id) ?? []).map((lap) => lap.id),
    ...items.flatMap((item) => item.kind === "run" ? [item.lap.id] : []),
  ];
  const selected = [...sessionIds.map((id) => selectedSessions.has(id)), ...lapIds.map((id) => selectedLaps.has(id))];
  const allSelected = selected.length > 0 && selected.every(Boolean);
  return (
    <input
      type="checkbox"
      aria-label={m.tunes_select_all()}
      checked={allSelected}
      ref={(input) => { if (input) input.indeterminate = !allSelected && selected.some(Boolean); }}
      onChange={(event) => {
        setSelectedSessions(withIds(sessionIds, event.target.checked));
        setSelectedLaps(withIds(lapIds, event.target.checked));
      }}
    />
  );
}
