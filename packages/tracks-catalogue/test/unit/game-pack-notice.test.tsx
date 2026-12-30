import { act, renderWithQueries, screen, testQueryClient, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import type { GamePackStatus, VersionInfo } from "@raceiq/shared/platform/runtime/version-info";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { GamePackNotice } from "../../ui/GamePackNotice";
import "../support/tracks-page";

const show = (status: Partial<GamePackStatus>) => act(() => telemetryStore.actions.setVersionInfo({
  packs: [{ gameId: "ac-evo", state: "ready", progress: null, error: null, usingOlderVersion: false, ...status }],
} as unknown as VersionInfo));
async function open() {
  const root = createRootRoute({ component: () => <GamePackNotice gameId="ac-evo" /> });
  const router = createRouter({
    routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: "$" })]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return { ...renderWithQueries(<RouterProvider router={router} />, testQueryClient()), router };
}

afterEach(() => {
  act(() => telemetryStore.actions.setVersionInfo(null as never));
});

test("missing files are explained until the download is ready", async () => {
  show({ state: "downloading", progress: { receivedBytes: 1, totalBytes: 2 } });
  await open();
  expect(screen.getByRole("status").textContent).toBe("Track maps and car images for Assetto Corsa Evo are downloading.");
  expect(screen.queryByRole("link")).toBeNull();
  show({ state: "ready" });
  expect(screen.queryByRole("status")).toBeNull();
});

test("a failed download leads to Updates", async () => {
  show({ state: "failed", error: "network" });
  const { user, router } = await open();
  await user.click(screen.getByRole("link", { name: "Open Updates" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/settings/updates"));
});

test("nothing is said while an older version is in use, or for a hidden game", async () => {
  show({ state: "failed", error: "network", usingOlderVersion: true });
  await open();
  expect(screen.queryByRole("status")).toBeNull();
  show({ gameId: "lmu", state: "queued" });
  expect(screen.queryByRole("status")).toBeNull();
});
