import { renderWithQueries, screen, testQueryClient, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { FreeRoamRouteScene } from "@raceiq/lap-replay/ui";
import { FreeRoamRoutePage } from "@raceiq/tracks-catalogue/ui";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { WebGPURenderer } from "three/webgpu";
import { ControlLabelsHost } from "../../src/features/control-labels-host";

initGameAdapters();
afterEach(() => mock.restore());

const edge = (z: number) => [0, 100, 200].map((x) => ({ x, y: 5, z }));
const ROUTE = { id: "sr_a", name: "Adenau Rennen", gates: [], path: [0, 100, 200].map((x) => ({ x, z: 0 })), leftEdge: edge(-4), rightEdge: edge(4), lengthM: 200, segments: [], legs: [], sectors: [] };
const TRACK = { id: "eifel", name: "Eifel", variant: "Freeroam", category: "free-roam", location: "Eifel", country: "DE", lengthKm: 0, hasOutline: false, createdAt: null, cornerCount: null, mapUrl: "/map.svg" };

test("without an AC EVO installation the 3D view says so and shows the road edges", async () => {
  // happy-dom has no graphics device; everything after the renderer starts is the real scene.
  spyOn(WebGPURenderer.prototype, "init").mockImplementation(async function (this: WebGPURenderer) { return this; });
  spyOn(WebGPURenderer.prototype, "render").mockImplementation(() => {});
  spyOn(WebGPURenderer.prototype, "dispose").mockImplementation(() => {});
  spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), "http://localhost");
    if (pathname.endsWith("/routes/sprint-race/sr_a")) return Response.json({ route: ROUTE, laps: [] });
    return Response.json({ error: "unavailable" }, { status: 503 });
  }) as typeof globalThis.fetch);
  const queryClient = testQueryClient();
  queryClient.setQueryData(["tracks", "ac-evo"], [TRACK]);
  const root = createRootRoute();
  const page = createRoute({ getParentRoute: () => root, path: "/tracks/$trackId", component: () => <FreeRoamRoutePage kind="sprint-race" routeId="sr_a" tab="info" FreeRoamRouteScene={FreeRoamRouteScene} /> });
  const router = createRouter({ routeTree: root.addChildren([page]), history: createMemoryHistory({ initialEntries: ["/tracks/eifel"] }) });
  await router.load();
  const { user, container } = renderWithQueries(
    <ControlLabelsHost><GameRouteProvider value="ac-evo"><RouterProvider router={router as never} /></GameRouteProvider></ControlLabelsHost>,
    queryClient,
  );

  await user.click(await screen.findByRole("button", { name: "3D" }));
  await waitFor(() => expect(container.querySelector('[data-free-roam-scene-state="unavailable"][data-free-roam-road-edges="true"]')).not.toBeNull());
  expect(screen.getByRole("status").textContent).toBe("AC EVO installation or scene reader unavailable. Showing the road edges.");
});
