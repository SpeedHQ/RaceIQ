import { controlLabels, renderWithQueries, testQueryClient } from "@raceiq/test-dom";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { RaceIqOnlineProvider } from "@raceiq/online/ui";
import { authStatus } from "@raceiq/client-platform/test-support/auth-status";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider, useParams } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { Settings } from "../../ui/settings/Settings";
import { onlineHost } from "./online-host";

/** Settings that a save changes, as the server keeps them. */
export function savedSettings(initial: Record<string, unknown> = {}) {
  const settings: Record<string, unknown> = { ...DEFAULT_DISPLAY_SETTINGS, ...initial };
  return {
    settings,
    routes: {
      "GET /api/settings": () => ({ ...settings }),
      "PUT /api/settings": (call: { body: object }) => {
        Object.assign(settings, call.body);
        return { ok: true };
      },
    },
  };
}

export function renderSettings(ui: ReactElement, settings: Record<string, unknown> = {}, seed: (client: ReturnType<typeof testQueryClient>) => void = () => {}) {
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, ...settings });
  seed(queryClient);
  return renderWithQueries(<ControlLabelsProvider labels={controlLabels}><RaceIqOnlineProvider host={onlineHost}>{ui}</RaceIqOnlineProvider></ControlLabelsProvider>, queryClient);
}

function SettingsRoute() {
  const { section } = useParams({ strict: false }) as { section?: string };
  return <Settings section={section} />;
}

/** Opens the settings page at an address, under the same routes as the app. */
export async function openSettingsPage(path: string, settings: Record<string, unknown> = {}) {
  const root = createRootRoute({ beforeLoad: () => ({ auth: authStatus() }) });
  const page = createRoute({ getParentRoute: () => root, path: "/settings", component: SettingsRoute });
  const routeTree = root.addChildren([page.addChildren([
    createRoute({ getParentRoute: () => page, path: "/" }),
    createRoute({ getParentRoute: () => page, path: "$section" }),
  ])]);
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  await router.load();
  return { ...renderSettings(<RouterProvider router={router} />, settings), router, address: () => router.state.location.href };
}
