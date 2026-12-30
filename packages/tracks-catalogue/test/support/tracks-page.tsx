import { controlLabels, renderWithQueries, testQueryClient } from "@raceiq/test-dom";
import { spyOn } from "bun:test";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";
import type { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { TrackLap } from "../../contracts/laps";

initGameAdapters();

/**
 * Answers each request by path, with `null` for a path without an answer; call the result to restore `fetch`.
 * An answer that depends on the query is a function of it. `requests` holds each path with its query.
 */
export function serve(answers: Record<string, unknown>): { paths: string[]; requests: { path: string; query: URLSearchParams }[]; restore: () => void } {
  const paths: string[] = [];
  const requests: { path: string; query: URLSearchParams }[] = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    const path = decodeURIComponent(url.pathname);
    paths.push(path);
    requests.push({ path, query: url.searchParams });
    const served = answers[path];
    const answer: unknown = typeof served === "function" ? served(url.searchParams) : served;
    if (typeof answer === "string") return new Response(answer);
    return Response.json(answer ?? null, { status: answer === undefined ? 404 : 200 });
  }) as typeof globalThis.fetch);
  return { paths, requests, restore: () => fetch.mockRestore() };
}

/** Renders pages at their route patterns; every other address renders nothing, so tests read `router.state.location`. */
export async function renderPages(gameId: GameId, path: string, pages: Record<string, () => ReactNode>, queryClient: QueryClient = testQueryClient()) {
  const root = createRootRoute();
  const routes = Object.entries(pages).map(([pattern, component]) => createRoute({ getParentRoute: () => root, path: pattern, component }));
  const elsewhere = createRoute({ getParentRoute: () => root, path: "$", component: () => null });
  const router = createRouter({ routeTree: root.addChildren([...routes, elsewhere]), history: createMemoryHistory({ initialEntries: [path] }) });
  await router.load();
  const view = renderWithQueries(
    <ControlLabelsProvider labels={controlLabels}>
      <GameRouteProvider value={gameId}><RouterProvider router={router as never} /></GameRouteProvider>
    </ControlLabelsProvider>,
    queryClient,
  );
  return { ...view, router };
}

export function trackInfo(extra: Partial<TrackInfo> = {}): TrackInfo {
  return { id: "110", name: "Fixture Ring", location: "Town", country: "DE", variant: "GP", lengthKm: 5, hasOutline: false, createdAt: null, cornerCount: null, ...extra };
}

type LapRow = [lapId: number, sessionId: number, carId: string, lapTime: number, sectors: number[] | null, tyre: string | null, isValid?: boolean];

export function trackLaps(rows: LapRow[]): TrackLap[] {
  return rows.map(([lapId, sessionId, carId, lapTime, sectorTimes, tyreCompound, isValid = true]) => ({
    processing: { state: "ready", stage: null, error: null }, lapId, lapNumber: lapId % 100, lapTime, carId, carName: `Fixture car ${carId}`, carClass: "A", pi: 700,
    createdAt: `2026-01-${10 + sessionId} 12:0${lapId % 10}:00`, sessionId, sectorTimes, isValid, classification: null, invalidReason: null, division: null, notes: null, tyreCompound,
  }));
}

/** Three sessions of 3, 2 and 4 laps; lap 303 is the fastest but invalid, lap 304 has no tyre. */
export const THREE_SESSIONS = trackLaps([
  [101, 1, "1", 92, [30, 31, 31], "soft"],
  [102, 1, "1", 91, [29.5, 30.5, 31], "soft"],
  [103, 1, "1", 93, [30.5, 31.5, 31], "soft"],
  [201, 2, "2", 90.5, [29, 30.5, 31], "medium"],
  [202, 2, "2", 90, [29.2, 30, 30.8], "medium"],
  [301, 3, "1", 89.5, [29.1, 29.9, 30.5], "soft"],
  [302, 3, "1", 89, [28.8, 30, 30.2], "soft"],
  [303, 3, "1", 88, [28, 30, 30], "soft", false],
  [304, 3, "1", 89.8, [29, 30.1, 30.7], null],
]);

/** The desktop half of the laps view; the phone layout renders the same facts beside it. */
export const desktopHalf = (container: HTMLElement) => container.querySelector("table")!.closest<HTMLElement>('[style*="--lap-toolbar-height"]')!;
