import { act, fireEvent, renderWithQueries, screen, testQueryClient } from "@raceiq/test-dom";
import { spyOn } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LogbookVisit } from "@raceiq/shared/racing/laps/logbook";
import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from "@tanstack/react-router";
import type { ReactNode } from "react";

initGameAdapters();

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

/** Two visits in one car at one track with a 1 s gain and a faster invalid lap, then an older visit elsewhere without a valid lap. */
export const VISITS: LogbookVisit[] = [
  { sessionId: 9004, trackId: "t1", carId: "c1", createdAt: daysAgo(0), laps: [{ id: 41, time: 90, valid: false }, { id: 42, time: 100.5, valid: true }] },
  { sessionId: 9003, trackId: "t1", carId: "c1", createdAt: daysAgo(1), laps: [{ id: 31, time: 101.5, valid: true }] },
  { sessionId: 9002, trackId: "t2", carId: "c2", createdAt: daysAgo(20), laps: [{ id: 21, time: 99, valid: false }] },
];

type Answer = (gameId: string | null) => unknown;

/** Answers each path per game; nothing is a server failure. Restore `fetch` with the returned function. */
export function serveLogbook(answers: Record<string, Answer>): () => void {
  const fetch = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const answer = answers[url.pathname]?.(new Headers(init?.headers).get("X-Game-Id") ?? url.searchParams.get("gameId"));
    return Response.json(answer ?? { error: "failed" }, { status: answer == null ? 500 : 200 });
  }) as typeof globalThis.fetch);
  return () => fetch.mockRestore();
}

export function renderLogbook(gameId: GameId, page: ReactNode) {
  const queryClient = testQueryClient();
  queryClient.setQueryData(["logbook-car-models"], true);
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory({ initialEntries: ["/"] }) });
  const tree = (id: GameId, content: ReactNode) => <RouterContextProvider router={router as never}><GameRouteProvider value={id}>{content}</GameRouteProvider></RouterContextProvider>;
  const view = renderWithQueries(tree(gameId, page), queryClient);
  return { ...view, switchGame: (next: GameId, content: ReactNode) => view.rerender(tree(next, content)) };
}

/** Replaces the search text. happy-dom reports no native input events, so React reads the value of the focused field on the next key event. */
export function searchFor(value: string): void {
  const search = screen.getByRole("searchbox");
  act(() => search.focus());
  fireEvent.input(search, { target: { value } });
  fireEvent.keyUp(search);
}
