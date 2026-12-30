import { useState, type ComponentProps } from "react";
import { findOpenRun } from "./events";
import { sessionRowKey, type SessionListItem } from "./helpers";

export type CardSelection = Pick<ComponentProps<"article">, "aria-current" | "onClickCapture" | "onFocusCapture">;

export function listItemKey(item: SessionListItem): string {
  return item.kind === "event" ? `event-${item.event.id}` : sessionRowKey(item);
}

/** A merged event takes the id of its first recording, so an event is found again by any recording it holds. */
function isSameItem(item: SessionListItem, chosen: SessionListItem): boolean {
  if (item.kind === "run") return chosen.kind === "run" && item.lap.id === chosen.lap.id;
  return chosen.kind === "event" && item.event.sessions.some((session) => session.id === chosen.event.id);
}

/** The last item the driver used or opened; the first item while that one is not on the page. */
export function useSelectedItem(items: readonly SessionListItem[], openSessionId: number | undefined) {
  const [chosen, setChosen] = useState<SessionListItem | null>(null);
  const [seenOpenKey, setSeenOpenKey] = useState<string>();
  const openItem = items.find((item) => item.kind === "event" && findOpenRun(item.event, openSessionId) !== null);
  const openKey = openItem && `${openSessionId}:${listItemKey(openItem)}`;
  if (openKey !== seenOpenKey) {
    setSeenOpenKey(openKey);
    if (openItem) setChosen(openItem);
  }
  const selected = (chosen && items.find((item) => isSameItem(item, chosen))) ?? items[0];
  return { selected, select: setChosen };
}
