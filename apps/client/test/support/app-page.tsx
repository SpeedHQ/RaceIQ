import { controlLabels, renderWithQueries, testQueryClient } from "@raceiq/test-dom";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import type { AuthStatus } from "@raceiq/client-platform/rpc/platform-routes";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { GameId } from "@raceiq/shared/games/ids";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { ComponentType } from "react";

initGameAdapters();

export const serverError = () => Response.json({ error: "test failure" }, { status: 500 });

export function authStatus(overrides: Partial<AuthStatus> = {}): AuthStatus {
  return {
    pending: false, protected: false, authenticated: true, csrf: null, upgrade: false, overrides: [], language: "en", onboardingComplete: true,
    features: featureFlags(), network: null, interfaces: [], activeHosts: ["127.0.0.1"], port: 3117, allowedOriginsOverride: null, ...overrides,
  };
}

interface PageOptions {
  path: string;
  gameId?: GameId | null;
  auth?: Partial<AuthStatus>;
  settings?: Record<string, unknown>;
  queryClient?: ReturnType<typeof testQueryClient>;
}

/** Renders one page component inside a router that accepts every address, so a test can read where a click leads. */
export async function renderPage(Page: ComponentType, { path, gameId = null, auth, settings, queryClient = testQueryClient() }: PageOptions) {
  queryClient.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, ...settings });
  const root = createRootRoute({ beforeLoad: () => ({ auth: authStatus(auth) }), component: Page });
  const anywhere = createRoute({ getParentRoute: () => root, path: "$" });
  const router = createRouter({ routeTree: root.addChildren([anywhere]), history: createMemoryHistory({ initialEntries: [path] }) });
  await router.load();
  const page = renderWithQueries(
    <ControlLabelsProvider labels={controlLabels}>
      <GameRouteProvider value={gameId}><RouterProvider router={router as never} /></GameRouteProvider>
    </ControlLabelsProvider>,
    queryClient,
  );
  return { ...page, router, address: () => router.state.location.href };
}
