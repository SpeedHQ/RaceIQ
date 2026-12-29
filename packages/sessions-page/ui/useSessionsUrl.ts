import { getGameRoute } from "@raceiq/client-platform/stores/game";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useCallback, useRef, useState } from "react";
import { normalizeSessionsQuery, validateSessionsSearch, type SessionsSearch } from "../contracts/search";
import type { SessionsActivity, SessionsTab, SessionsView } from "./types";

const VIEW_STORAGE_KEY = "raceiq:sessions-view";
const storedView = (): SessionsView => (localStorage.getItem(VIEW_STORAGE_KEY) === "list" ? "list" : "events");

/** Keystrokes closer together than this share one history entry, so Back undoes a search instead of a letter. */
const TYPING_PAUSE_MS = 1000;

/** `page` is stored with the history entry; leave it out to let the page follow the open recording. */
type UrlUpdate = { page?: number; replace?: boolean; resetScroll?: boolean };
type UpdateSessionsUrl = (next: Partial<SessionsSearch>, update: UrlUpdate) => Promise<void>;

function savedPageOf(state: object): number | undefined {
  const page = "sessionsPage" in state ? state.sessionsPage : undefined;
  return typeof page === "number" && Number.isSafeInteger(page) && page >= 0 ? page : undefined;
}

/**
 * The address of this page, with its search and history state from the same navigation.
 * The router reports the next address while this page is still shown, so the last address of this page is kept until it unmounts.
 */
function useSessionsLocation(gameId: string | null) {
  const location = useLocation();
  const [lastLocation, setLastLocation] = useState(location);
  const isCurrent = gameId !== null && location.pathname.replace(/\/$/, "") === `${getGameRoute(gameId)}/sessions`;
  if (isCurrent && lastLocation !== location) setLastLocation(location);
  return { location: isCurrent ? location : lastLocation, isCurrent };
}

export function useSessionsUrl(gameId: string | null) {
  const navigate = useNavigate();
  const { location, isCurrent } = useSessionsLocation(gameId);
  const search = validateSessionsSearch(location.search);
  const savedPage = savedPageOf(location.state);
  const lastTypedAtRef = useRef(0);
  const view = search.view ?? storedView();
  const tab: SessionsTab = search.tab ?? "mine";
  // Only AC EVO has free-roam runs; other games list circuit sessions only.
  const activity: SessionsActivity = (gameId === "ac-evo" && search.activity) || "all";
  const favoriteOnly = search.favorites === true;

  const updateUrl = useCallback<UpdateSessionsUrl>(
    (next, { page, replace = false, resetScroll = false }) => {
      lastTypedAtRef.current = 0;
      return navigate({
        to: ".",
        search: ((previous: Record<string, unknown>) => ({ ...previous, ...next })) as never,
        state: (page === undefined ? {} : { sessionsPage: page }) as never,
        replace,
        resetScroll,
      });
    },
    [navigate],
  );
  const setPage = useCallback((page: number) => void updateUrl({}, { page, replace: true }), [updateUrl]);
  const { searchText, setSearch, clearSearchText } = useSearchText(search.q, lastTypedAtRef, updateUrl);

  const setTab = (next: SessionsTab) => void updateUrl({ tab: next === "mine" ? undefined : next, open: undefined }, { page: 0, resetScroll: true });
  const setActivity = (next: SessionsActivity) => void updateUrl({ activity: next === "all" ? undefined : next }, { page: 0, resetScroll: true });
  const setFavoriteOnly = (next: boolean) => void updateUrl({ favorites: next || undefined }, { page: 0 });
  const setView = (next: SessionsView) => {
    localStorage.setItem(VIEW_STORAGE_KEY, next);
    void updateUrl({ view: next, open: undefined }, { page: 0, replace: true });
  };
  const clearFilters = () => {
    clearSearchText();
    void updateUrl({ q: undefined, favorites: undefined }, { page: 0 });
  };
  const query = normalizeSessionsQuery(searchText) ?? "";
  return {
    view, openSessionId: search.open, tab, activity, favoriteOnly, query, searchText, savedPage, isCurrent, historyState: location.state,
    setTab, setActivity, setView, setFavoriteOnly, setSearch, setPage, updateUrl,
    clearFilters: query || favoriteOnly ? clearFilters : null,
  };
}

/** The URL holds the trimmed query. The typed text is kept only while it stands for that query, or while its navigation is under way. */
function useSearchText(urlQuery: string | undefined, lastTypedAtRef: { current: number }, updateUrl: UpdateSessionsUrl) {
  const [typed, setTyped] = useState({ text: "", pending: false });
  const latestEditRef = useRef(0);
  const showsTyped = typed.pending || normalizeSessionsQuery(typed.text) === urlQuery;
  const searchText = showsTyped ? typed.text : urlQuery ?? "";

  const setSearch = (text: string) => {
    const q = normalizeSessionsQuery(text);
    if (q === normalizeSessionsQuery(searchText)) {
      setTyped((current) => ({ ...current, text }));
      return;
    }
    const now = Date.now();
    const replace = showsTyped && now - lastTypedAtRef.current < TYPING_PAUSE_MS;
    const edit = ++latestEditRef.current;
    setTyped({ text, pending: true });
    void updateUrl({ q }, { page: 0, replace }).finally(() => {
      if (latestEditRef.current === edit) setTyped((current) => ({ ...current, pending: false }));
    });
    lastTypedAtRef.current = now;
  };
  const clearSearchText = () => {
    latestEditRef.current++;
    setTyped({ text: "", pending: false });
  };
  return { searchText, setSearch, clearSearchText };
}
