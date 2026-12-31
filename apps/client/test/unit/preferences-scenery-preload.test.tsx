import { answerRequests, controlLabels, renderWithQueries, waitFor } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { Route } from "../../src/routes/$gameid/sessions/$sessionId/replay/$lapId";
import { analyseRoutes } from "../support/analyse-page";
import { compareLap, compareRoutes, openCompare } from "../support/compare-page";
import { withoutGraphics } from "../support/replay-lap";

const TRACK = "5";
const laps = [7, 8].map((id) => compareLap(id, { gameId: "f1-2025", trackId: TRACK }));
const unanswered = () => new Promise<Response>(() => {});
const VENUE = "/api/replay/f1-scene/venue";
/** Every request that carries lap telemetry waits forever, so only the page itself can ask for the scenery. */
const withoutTelemetry = (routes: Record<string, unknown>) => ({
  ...Object.fromEntries(Object.entries(routes).map(([route, answer]) => [route, /telemetry|replay/.test(route) ? unanswered : answer])),
  [`GET ${VENUE}`]: unanswered,
});

const sceneryTracks = (calls: ReturnType<typeof answerRequests>) => calls.filter(({ path }) => path === VENUE).map(({ search }) => search.get("trackId"));

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("spectate-scenery", "true");
  withoutGraphics();
});
afterEach(() => { mock.restore(); });

test("Spectate asks for the track scenery of the chosen laps while their telemetry is still loading", async () => {
  const { calls } = await openCompare({ view: "spectate", track: TRACK, carA: "1", carB: "1", lapA: 7, lapB: 8 }, { gameId: "f1-2025", laps, routes: withoutTelemetry(compareRoutes(laps)) });
  await waitFor(() => expect(calls.some(({ path }) => path === "/api/laps/aligned-telemetry")).toBe(true));
  expect(sceneryTracks(calls)).toEqual([TRACK]);
});

test("Replay asks for the track scenery of its lap while the telemetry is still loading", async () => {
  const calls = answerRequests(withoutTelemetry(analyseRoutes(laps)) as never);
  const root = createRootRoute();
  const replay = Route.update({ id: "/$gameid/sessions/$sessionId/replay/$lapId", path: "/$gameid/sessions/$sessionId/replay/$lapId", getParentRoute: () => root } as never);
  const router = createRouter({ routeTree: root.addChildren([replay as never]), history: createMemoryHistory({ initialEntries: ["/f125/sessions/3/replay/7"] }) });
  await router.load();
  renderWithQueries(<ControlLabelsProvider labels={controlLabels}><GameRouteProvider value="f1-2025"><RouterProvider router={router as never} /></GameRouteProvider></ControlLabelsProvider>);
  await waitFor(() => expect(calls.some(({ path }) => path === "/api/laps/7/replay-parts")).toBe(true));
  expect(sceneryTracks(calls)).toEqual([TRACK]);
});
