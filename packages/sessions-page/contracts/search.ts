export type SessionsTab = "mine" | "others";
/** AC EVO activity filter: circuit sessions, or free-roam runs of one kind. */
export type SessionsActivity = "all" | "circuits" | "time-attack" | "sprint-race";
export type SessionsView = "events" | "list";
/** `open` is the ID of a recording whose stage is expanded in the Events view. */
export type SessionsSearch = { tab?: SessionsTab; activity?: Exclude<SessionsActivity, "all">; view?: SessionsView; open?: number };

const ACTIVITIES: readonly unknown[] = ["circuits", "time-attack", "sprint-race"] satisfies Exclude<SessionsActivity, "all">[];

export function validateSessionsSearch(search: Record<string, unknown>): SessionsSearch {
  const tab = search.tab === "others" || search.tab === "mine" ? search.tab : search.tab === "recorded" || search.tab === "imported" ? "mine" : undefined;
  const activity = ACTIVITIES.includes(search.activity) ? search.activity as Exclude<SessionsActivity, "all"> : undefined;
  const view = search.view === "events" || search.view === "list" ? search.view : undefined;
  const open = Number(search.open);
  return { tab, activity, view, open: Number.isSafeInteger(open) && open > 0 ? open : undefined };
}
