export type SessionsTab = "mine" | "others";
/** AC EVO activity filter: circuit sessions, or free-roam runs of one kind. */
export type SessionsActivity = "all" | "circuits" | "time-attack" | "sprint-race";
export type SessionsView = "events" | "list";
/** `open` is the ID of a recording whose stage is expanded in the Events view. */
export type SessionsSearch = { tab?: SessionsTab; activity?: Exclude<SessionsActivity, "all">; view?: SessionsView; open?: number; q?: string; favorites?: true };

const ACTIVITIES: readonly unknown[] = ["circuits", "time-attack", "sprint-race"] satisfies Exclude<SessionsActivity, "all">[];

/** Longest search text kept in the URL; the rest is cut off so a huge `q` stays harmless. */
const MAX_QUERY_LENGTH = 200;

/** Trims and caps search text, so the URL and the filtered list always use the same value. Empty text becomes `undefined`. The router reads `?q=911` as a number. */
export function normalizeSessionsQuery(value: unknown): string | undefined {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string") return undefined;
  // The cap can cut an emoji in half, and a URL cannot carry the remaining half.
  const query = text.trim().slice(0, MAX_QUERY_LENGTH).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
  return query || undefined;
}

export function validateSessionsSearch(search: Record<string, unknown>): SessionsSearch {
  const tab = search.tab === "others" || search.tab === "mine" ? search.tab : search.tab === "recorded" || search.tab === "imported" ? "mine" : undefined;
  const activity = ACTIVITIES.includes(search.activity) ? search.activity as Exclude<SessionsActivity, "all"> : undefined;
  const view = search.view === "events" || search.view === "list" ? search.view : undefined;
  const open = Number(search.open);
  return {
    tab,
    activity,
    view,
    open: Number.isSafeInteger(open) && open > 0 ? open : undefined,
    q: normalizeSessionsQuery(search.q),
    favorites: search.favorites === true || search.favorites === "true" ? true : undefined,
  };
}
