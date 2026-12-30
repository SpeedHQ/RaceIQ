import { renderWithQueries, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, spyOn, test } from "bun:test";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from "@tanstack/react-router";
import { OpponentLapReplay } from "../../src/components/analyse/OpponentLapReplay";
import { ControlLabelsHost } from "../../src/features/control-labels-host";
import { catalogOf, choose, opponentLap, playerLap, select } from "../support/opponent-laps";

type Catalog = ReturnType<typeof catalogOf>;

let restore = () => {};
afterEach(() => restore());

test("choosing Me in the opponent replay shows the player's own laps, and picking one leaves the opponent", async () => {
  const laps = [playerLap(), playerLap({ id: 8, lapNumber: 2, lapTime: 13 })];
  const fetch = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), "http://localhost");
    if (pathname === "/api/laps") return Response.json(laps);
    if (pathname === "/api/laps/7/opponent-laps") return Response.json(catalogOf({ laps: [opponentLap("full")] }));
    if (pathname === "/api/sessions") return Response.json([]);
    return Response.json({ envelopes: [] });
  }) as typeof globalThis.fetch);
  restore = () => fetch.mockRestore();
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory({ initialEntries: ["/lmu/sessions/3/replay/7?opponentLap=full&opponentRevision=r1"] }) });
  const { user } = renderWithQueries(
    <RouterContextProvider router={router as never}>
      <GameRouteProvider value="lmu">
        <ControlLabelsHost><OpponentLapReplay anchor={laps[0]} opponentLapId="full" sourceRevision="r1" /></ControlLabelsHost>
      </GameRouteProvider>
    </RouterContextProvider>,
  );
  await waitFor(() => expect(select("Driver").value).toBe("Controlled opponent"));

  await choose(user, "Driver", "Me");
  const lap = () => screen.getByRole<HTMLInputElement>("combobox", { name: "Lap" });
  expect(lap().value).toContain("Lap 1 · 0:12.000");
  await user.click(lap());
  await user.click(await screen.findByRole("option", { name: /Lap 2 · 0:13\.000/ }));
  await waitFor(() => expect(router.history.location.pathname).toBe("/lmu/sessions/3/replay/8"));
  expect(router.history.location.search).toBe("");
});

function openReplay(routes: Record<string, () => Response>) {
  const fetch = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
    const { pathname, searchParams } = new URL(String(input), "http://localhost");
    const sessionId = searchParams.get("sessionId");
    const route = routes[sessionId ? `${pathname}?sessionId=${sessionId}` : pathname];
    if (route) return route();
    if (pathname === "/api/laps") return Response.json([playerLap()]);
    if (pathname === "/api/sessions") return Response.json([]);
    return Response.json({ envelopes: [] });
  }) as typeof globalThis.fetch);
  restore = () => fetch.mockRestore();
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory({ initialEntries: ["/lmu/sessions/3/replay/7?opponentLap=full&opponentRevision=r1"] }) });
  const rendered = renderWithQueries(
    <RouterContextProvider router={router as never}>
      <GameRouteProvider value="lmu">
        <ControlLabelsHost><OpponentLapReplay anchor={playerLap()} opponentLapId="full" sourceRevision="r1" /></ControlLabelsHost>
      </GameRouteProvider>
    </RouterContextProvider>,
  );
  const status = () => rendered.container.querySelector<HTMLElement>("[data-opponent-state]");
  return { ...rendered, fetch, router, status };
}

const CATALOG_PATH = "/api/laps/7/opponent-laps";
const full = opponentLap("full");
const catalogCases: [string, Partial<Catalog>, string][] = [
  ["removed", { opponentRetention: "removed" }, "Opponent data was removed"],
  ["not-recorded", { opponentRetention: "not-recorded" }, "Opponent data was not recorded for this session"],
  ["missing", { opponentAvailability: "missing" }, "Missing"],
  ["corrupt", { opponentAvailability: "corrupt" }, "Recording metadata is invalid"],
  ["waiting-finalization", { indexState: "waiting-finalization" }, "Opponent laps will be available after recording ends."],
  ["queued", { indexState: "queued" }, "Opponent laps are queued for preparation."],
  ["building", { indexState: "building" }, "Preparing opponent laps…"],
  ["not-required", { indexState: "not-required" }, "Recorded opponent data is unavailable."],
  ["source-changed", { sourceRevision: "r2" }, "Unavailable"],
  ["missing", { laps: [] }, "Unavailable"],
  ["empty", {}, "No telemetry data for this lap."],
];

test.each(catalogCases)("the opponent replay explains why it cannot play: %s", async (state, catalog, message) => {
  const { status } = openReplay({ [CATALOG_PATH]: () => Response.json(catalogOf({ laps: [full], ...catalog })) });
  await waitFor(() => expect(status()?.dataset.opponentState).toBe(state));
  expect(status()!.textContent).toBe(message);
});

test.each([
  ["removed", "OPPONENT_DATA_REMOVED", "Opponent data was removed"],
  ["source-changed", "SOURCE_CHANGED", "Unavailable"],
  ["missing", "OPPONENT_LAP_NOT_FOUND", "Unavailable"],
  ["unavailable", "STORAGE_IO_ERROR", "Unavailable"],
] as const)("the opponent replay shows a refused request as %s", async (state, code, message) => {
  const { status } = openReplay({ [CATALOG_PATH]: () => Response.json({ error: "refused", code }, { status: 409 }) });
  await waitFor(() => expect(status()?.dataset.opponentState).toBe(state));
  expect(status()!.textContent).toBe(message);
});

test("a failed opponent preparation is an alert that can be checked again", async () => {
  let catalog = catalogOf({ laps: [full], indexState: "failed" });
  const { status, user } = openReplay({ [CATALOG_PATH]: () => Response.json(catalog) });
  await waitFor(() => expect(status()?.dataset.opponentState).toBe("failed"));
  expect(screen.getByRole("alert").textContent).toContain("Opponent lap preparation failed");
  catalog = catalogOf({ opponentRetention: "removed" });
  await user.click(screen.getByRole("button", { name: "Refresh status" }));
  await waitFor(() => expect(status()?.dataset.opponentState).toBe("removed"));
});

test("choosing another session opens its first ready lap with a playable opponent", async () => {
  const session = (id: number, createdAt: string) => ({ id, gameId: "lmu", trackId: "bahrain", carId: "499p", createdAt, processing: { state: "ready", stage: null, error: null } });
  const { router, user } = openReplay({
    [CATALOG_PATH]: () => Response.json(catalogOf({ laps: [full] })),
    "/api/sessions": () => Response.json([session(3, "2026-01-02 10:00:00"), session(4, "2026-01-01 10:00:00")]),
    "/api/laps?sessionId=4": () => Response.json([playerLap({ id: 12, sessionId: 4, lapNumber: 3 }), playerLap({ id: 11, sessionId: 4, lapNumber: 2 })]),
    "/api/laps/11/opponent-laps": () => Response.json(catalogOf({ playerLapId: 11, sourceRevision: "r9", laps: [opponentLap("times", { mode: "timing-only" }), opponentLap("other")] })),
    "/api/resolve-names": () => Response.json({ trackNames: { bahrain: "Bahrain" }, carNames: { "499p": "Ferrari 499P" } }),
  });
  await waitFor(() => expect(select("Sessions").value).toContain("Bahrain"));
  await user.click(select("Sessions"));
  await user.click((await screen.findAllByRole("option")).at(-1)!);
  await waitFor(() => expect(router.history.location.pathname).toBe("/lmu/sessions/4/replay/11"));
  expect(Object.fromEntries(new URLSearchParams(router.history.location.search))).toMatchObject({ opponentLap: "other", opponentRevision: "r9" });
});
