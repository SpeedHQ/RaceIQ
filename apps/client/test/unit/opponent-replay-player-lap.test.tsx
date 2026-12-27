import { renderWithQueries, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, spyOn, test } from "bun:test";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from "@tanstack/react-router";
import { OpponentLapReplay } from "../../src/components/analyse/OpponentLapReplay";
import { ControlLabelsHost } from "../../src/features/control-labels-host";
import { catalogOf, choose, opponentLap, playerLap, select } from "../support/opponent-laps";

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
