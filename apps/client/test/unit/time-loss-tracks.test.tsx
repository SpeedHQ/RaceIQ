import { answerRequests, renderWithQueries, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import type { CompareSearch } from "@raceiq/client-platform/routes/game-routes";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from "@tanstack/react-router";
import { LapComparison } from "../../src/components/comparison/LapComparison";
import { ControlLabelsHost } from "../../src/features/control-labels-host";
import { playerLap } from "../support/opponent-laps";

afterEach(() => { mock.restore(); });

test("laps of different tracks are never compared, so there is no time loss between them", async () => {
  const lap = playerLap({ gameId: "acc" });
  const other = playerLap({ gameId: "acc", id: 8, trackId: "spa" });
  const calls = answerRequests({ "GET /api/laps": [lap, other], "GET /api/tunes": [], "GET /api/track-name/bahrain": () => new Response("Bahrain"), "GET /api/track-name/spa": () => new Response("Spa") });
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory({ initialEntries: ["/"] }) });
  renderWithQueries(
    <RouterContextProvider router={router as never}>
      <GameRouteProvider value="acc">
        <ControlLabelsHost>
          <LapComparison initialSearch={{ view: "spectate", track: lap.trackId, carA: lap.carId, carB: other.carId, lapA: lap.id, lapB: other.id } as CompareSearch} />
        </ControlLabelsHost>
      </GameRouteProvider>
    </RouterContextProvider>,
  );
  await waitFor(() => expect(screen.getByRole("button", { name: /^Lap A/ }).getAttribute("aria-label")).toContain("0:12.000"));
  expect(screen.getByText("Select two laps above to compare")).toBeDefined();
  expect(calls.filter(({ path }) => path.includes("/8")).map(({ path }) => path)).toEqual([]);
});
