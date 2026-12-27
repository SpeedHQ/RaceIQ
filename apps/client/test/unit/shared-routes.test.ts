import { expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { createMemoryHistory, createRouter, isRedirect } from "@tanstack/react-router";
import { routeTree } from "../../src/routeTree.gen";
import { Route as OverlaysIndex } from "../../src/routes/overlays.index";

initGameAdapters();
const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/"] }) });

test.each([["/live", "/live/"], ["/live/pit", "/live/pit"], ["/overlays/dashboards", "/overlays/dashboards"], ["/overlays/combo-1", "/overlays/combo-1"], ["/overlays/combo-2", "/overlays/combo-2"]])("%s is its own page, not a page of a game", (address, routeId) => {
  expect(router.matchRoutes(address, {}).at(-1)?.routeId).toBe(routeId as never);
});

test("the overlays entry opens the dashboards", () => {
  try {
    (OverlaysIndex.options.beforeLoad as () => void)();
  } catch (thrown) {
    expect(isRedirect(thrown) && thrown.options.to).toBe("/overlays/dashboards");
  }
  expect.assertions(1);
});

type BeforeLoad = (options: { params: unknown; search: unknown }) => void;
type Target = { to: string; params: Record<string, string>; search: true | Record<string, unknown> };

/** Follows the redirects of the session analyse routes to the address that opens. */
function openSessionAnalyse(address: string): string {
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [address] }) });
  const { pathname, search } = router.latestLocation;
  const match = router.matchRoutes(pathname, search).at(-1)!;
  const beforeLoad = (router.routesById as Record<string, { options: { beforeLoad?: BeforeLoad } }>)[match.routeId]!.options.beforeLoad;
  try {
    beforeLoad?.({ params: match.params, search: match.search });
  } catch (thrown) {
    if (!isRedirect(thrown)) throw thrown;
    const target = thrown.options as unknown as Target;
    return openSessionAnalyse(router.buildLocation({ to: target.to, params: target.params, search: target.search === true ? match.search : target.search } as never).href);
  }
  return address;
}

test.each([
  ["/acc/sessions/7/analyse", "/acc/sessions/7/analyse/debrief"],
  ["/acc/sessions/7/analyse/overview", "/acc/sessions/7/analyse/debrief"],
  ["/acc/sessions/7/analyse/issues?laps=%2211%22&primary=11", "/acc/sessions/7/analyse/debrief"],
  ["/acc/sessions/7/analyse/debrief?laps=%2211%22&primary=11", "/acc/sessions/7/analyse/debrief"],
  ["/acc/sessions/7/analyse/coaching?laps=%2211%22&primary=11", "/acc/sessions/7/analyse/coaching"],
  ["/acc/sessions/7/analyse/time-loss?laps=%2211%22&primary=11", "/acc/sessions/7/analyse/time-loss"],
  ["/iracing/sessions/7/analyse/coaching", "/iracing/sessions/7/analyse/debrief"],
])("%s opens %s without a lap selection", (address, opened) => {
  expect(openSessionAnalyse(address)).toBe(opened);
});

test.each(["?laps=11%2C12&primary=12", "/track?laps=11%2C12&primary=12"])("the chosen laps of analyse%s stay in the address of the Analyse view", (rest) => {
  expect(openSessionAnalyse(`/acc/sessions/7/analyse${rest}`)).toBe("/acc/sessions/7/analyse/track?laps=11%2C12&primary=12");
});
