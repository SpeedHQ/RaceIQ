import { render, screen, waitFor } from "@raceiq/test-dom";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { afterEach, expect, test } from "bun:test";
import { featureFlags, setFeatureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { AppSidebar } from "../../src/components/AppSidebar";

const flags = featureFlags();
afterEach(() => setFeatureFlags(flags));

function openSidebar() {
  const root = createRootRoute({
    component: () => <AppSidebar collapsed={false} connected={false} forzaReceiving={false} hiddenGames={[]} mobile={false} onOpenSettings={() => {}} onShowUpdate={() => {}} packetsPerSec={0} updateAvailable={false} />,
    notFoundComponent: () => null,
  });
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ["/overlays/streaming"] }) });
  render(<RouterProvider router={router as never} />);
}

test.each([[true, 1], [false, 0]])("with game overlays set to %p the sidebar has %p game overlay links", async (gameOverlays, links) => {
  setFeatureFlags({ ...flags, gameOverlays });
  openSidebar();
  await waitFor(() => screen.getByRole("link", { name: /^Browser sources|^Streaming/ }));
  expect(screen.queryAllByRole("link", { name: "Game overlay" })).toHaveLength(links);
});
