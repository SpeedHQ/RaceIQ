import { act, fireEvent, screen, testQueryClient, waitFor } from "@raceiq/test-dom";
import type { LeaderboardLap } from "@raceiq/online/contracts/leaderboard";
import { RaceIqOnlineProvider, type OnlineUiHost } from "@raceiq/online/ui";
import { afterEach, expect, test } from "bun:test";
import { Leaderboard } from "../../ui/leaderboard/Leaderboard";
import { renderPages, serve } from "../support/tracks-page";

const lap = (driver: string, carClass: string, lapTimeMs: number): LeaderboardLap => ({
  lapId: driver, driver: { userId: driver, displayName: driver }, lapTimeMs, acceptedAt: "2026-01-01T00:00:00Z", gameVersion: "0.4.1",
  car: { id: `car-${carClass}`, name: `Car ${carClass}`, class: carClass, imageUrl: null },
});

const signedOut = { port: { getState: () => new Promise(() => {}) } } as unknown as OnlineUiHost;

let server: ReturnType<typeof serve>;
afterEach(() => server.restore());

test("when a refresh removes the last lap of the chosen class, the board shows all laps", async () => {
  const gt3 = lap("Ada", "GT3", 140_000);
  const answers: Record<string, unknown> = { "/api/online/leaderboard/laps": { laps: [gt3, lap("Bea", "GT4", 150_000)] } };
  server = serve(answers);
  const client = testQueryClient();
  await renderPages("ac-evo", "/", { "/": () => <RaceIqOnlineProvider host={signedOut}><Leaderboard gameId="ac-evo" trackId="spa" /></RaceIqOnlineProvider> }, client);
  fireEvent.click(await screen.findByRole("tab", { name: "GT4" }));
  await waitFor(() => expect(screen.queryAllByText("Ada")).toHaveLength(0));

  answers["/api/online/leaderboard/laps"] = { laps: [gt3] };
  await act(() => client.invalidateQueries({ queryKey: ["leaderboard-laps"] }));
  expect((await screen.findAllByText("Ada")).length).toBeGreaterThan(0);
  expect(screen.queryAllByText("Bea")).toHaveLength(0);
});
