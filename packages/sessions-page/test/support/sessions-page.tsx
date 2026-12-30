import { controlLabels, renderWithQueries, testQueryClient } from "@raceiq/test-dom";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta, SessionMeta, SessionRecap } from "@raceiq/shared/racing/sessions/types";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { spyOn } from "bun:test";
import type { ComponentProps, ReactNode } from "react";
import { validateSessionsSearch } from "../../contracts";
import { SessionsPage } from "../../ui/SessionsPage";

initGameAdapters();

const processing = { state: "ready", stage: null, error: null } as const;
const SetupImport = () => null;
const StintTable: ComponentProps<typeof SessionsPage>["StintTable"] = ({ sources }) => <ul aria-label="Stints">{sources.map(({ sessionId, label }) => <li key={sessionId}>{sessionId} {label}</li>)}</ul>;

export function sessionMeta(id: number, extra: Partial<SessionMeta> = {}): SessionMeta {
  return { processing, id, gameId: "fm-2023", carId: "1", trackId: "2", createdAt: "2026-12-01T12:00:00Z", lapCount: 1, ...extra };
}

export function lapMeta(id: number, sessionId: number, extra: Partial<LapMeta> = {}): LapMeta {
  return { processing, id, sessionId, lapNumber: 1, lapTime: 90, isValid: true, classification: null, createdAt: "2026-12-01T12:00:00Z", carId: "1", trackId: "2", ...extra };
}

export function sectorRecap(sessionId: number, sectors: SessionRecap["sectors"]): Pick<SessionRecap, "sessionId" | "sectors"> {
  return { sessionId, sectors };
}

/** happy-dom has no layout; the selected event needs a workspace wide enough for two columns. */
export function widenWorkspace() {
  spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1300);
}

export const withLabels = (content: ReactNode) => <ControlLabelsProvider labels={controlLabels}>{content}</ControlLabelsProvider>;

export function sessionRoutes(sessions: SessionMeta[], laps: LapMeta[]) {
  return { "GET /api/sessions": () => sessions, "GET /api/laps": () => laps, "GET /api/resolve-names": { trackNames: { 2: "Fixture Ring" }, carNames: { 1: "Fixture car" } } };
}

type RenderOptions = { historyState?: object; beforeLoad?: () => Promise<void> };

/** Renders the content where the app shows the sessions page; every other address renders its own path. */
export async function renderAt(address: string, content: ReactNode, gameId: GameId = "fm-2023", { historyState, beforeLoad }: RenderOptions = {}) {
  const root = createRootRoute({ beforeLoad });
  const sessions = createRoute({ getParentRoute: () => root, path: "/$gameid/sessions", validateSearch: validateSessionsSearch, component: () => content });
  const elsewhere = createRoute({ getParentRoute: () => root, path: "$", component: () => <p>Another page</p> });
  const history = createMemoryHistory({ initialEntries: [address] });
  if (historyState) history.replace(address, historyState);
  const router = createRouter({ routeTree: root.addChildren([sessions, elsewhere]), history });
  await router.load();
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
  const page = renderWithQueries(
    withLabels(<GameRouteProvider value={gameId}><RouterProvider router={router as never} /></GameRouteProvider>),
    queryClient,
  );
  return { ...page, router, address: () => router.state.location.href };
}

export const openSessions = (address: string, gameId?: GameId, options?: RenderOptions) => renderAt(address, <SessionsPage SetupImport={SetupImport} StintTable={StintTable} />, gameId, options);
