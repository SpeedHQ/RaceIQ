import { render, screen, testQueryClient, waitFor } from "@raceiq/test-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { featureFlags, setFeatureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { GameOverlayPage } from "../../ui/components/GameOverlayPage";
import { HOST_STOPPED, OverlayApi } from "../support/overlay-api";

const flags = featureFlags();
let api: OverlayApi;

beforeEach(() => { api = OverlayApi.install(); });
afterEach(() => setFeatureFlags(flags));

function openPage() {
  const root = createRootRoute();
  const page = createRoute({ getParentRoute: () => root, path: "/overlays/game", component: GameOverlayPage });
  const streaming = createRoute({ getParentRoute: () => root, path: "/overlays/streaming", component: () => <h1>Browser sources</h1> });
  const router = createRouter({ routeTree: root.addChildren([page, streaming]), history: createMemoryHistory({ initialEntries: ["/overlays/game"] }) });
  render(<QueryClientProvider client={testQueryClient()}><RouterProvider router={router as never} /></QueryClientProvider>);
  return router;
}

test("a browser without RaceIQ Desktop gets the download and no overlay controls", async () => {
  api.host = { ...HOST_STOPPED, state: "unsupported" };
  openPage();
  await waitFor(() => screen.getByRole("heading", { name: "Install RaceIQ Desktop to use the game overlay" }));
  expect(screen.getByRole("link", { name: "Open the release page" }).getAttribute("href")).toBe("https://github.com/SpeedHQ/RaceIQ/releases/latest");
  expect(screen.queryByRole("heading", { name: "Overlay layout" })).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});

test("with game overlays off the page goes to the browser sources", async () => {
  setFeatureFlags({ ...flags, gameOverlays: false });
  const router = openPage();
  await waitFor(() => screen.getByRole("heading", { name: "Browser sources" }));
  expect(router.state.location.pathname).toBe("/overlays/streaming");
});
