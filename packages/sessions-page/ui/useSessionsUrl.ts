import { useNavigate, useSearch } from "@tanstack/react-router";
import { useCallback } from "react";
import type { SessionsSearch } from "../contracts/search";
import type { SessionsActivity, SessionsTab, SessionsView } from "./types";

const VIEW_STORAGE_KEY = "raceiq:sessions-view";
const storedView = (): SessionsView => (localStorage.getItem(VIEW_STORAGE_KEY) === "list" ? "list" : "events");

export function useSessionsUrl(gameId: string | null, setPage: (page: number) => void) {
  const navigate = useNavigate();
  const routeSearch = useSearch({ strict: false }) as { tab?: string; activity?: string; view?: SessionsView; open?: number };
  const view = routeSearch.view ?? storedView();
  const openSessionId = routeSearch.open;
  const tab: SessionsTab = routeSearch.tab === "others" ? "others" : "mine";
  // Only AC EVO has free-roam runs; other games list circuit sessions only.
  const activity: SessionsActivity = gameId === "ac-evo" && (routeSearch.activity === "circuits" || routeSearch.activity === "time-attack" || routeSearch.activity === "sprint-race")
    ? routeSearch.activity
    : "all";
  const setTab = useCallback(
    (nextTab: SessionsTab) => {
      navigate({ to: ".", search: ((previous: Record<string, unknown>) => ({ ...previous, tab: nextTab === "mine" ? undefined : nextTab, open: undefined })) as never });
      setPage(0);
    },
    [navigate, setPage],
  );
  const setActivity = useCallback(
    (nextActivity: SessionsActivity) => {
      // The sessions route validates its search; this updater only sets the activity key.
      navigate({ to: ".", search: ((previous: Record<string, unknown>) => ({ ...previous, activity: nextActivity === "all" ? undefined : nextActivity })) as never });
      setPage(0);
    },
    [navigate, setPage],
  );
  const replaceSearch = useCallback(
    (next: Partial<SessionsSearch>) =>
      void navigate({ to: ".", search: ((previous: Record<string, unknown>) => ({ ...previous, ...next })) as never, replace: true, resetScroll: false }),
    [navigate],
  );
  const setView = (next: SessionsView) => {
    localStorage.setItem(VIEW_STORAGE_KEY, next);
    setPage(0);
    replaceSearch({ view: next, open: undefined });
  };
  return { view, openSessionId, tab, activity, setTab, setActivity, setView, replaceSearch };
}
