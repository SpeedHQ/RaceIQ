import { renderWithQueries, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { AiPanel } from "../../ui/ai/AiPanel";

afterEach(() => { mock.restore(); });

test("without an AI provider the panel says so, and its button leads to the setup instead of an analysis", async () => {
  const requests: string[] = [];
  spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(`${init?.method ?? "GET"} ${input instanceof Request ? input.url : input}`);
    return Response.json({}, { status: 404 });
  }) as typeof fetch);
  const root = createRootRoute({ component: () => <AiPanel lapId={7} carName="Fixture Car" trackName="Fixture Ring" segments={null} /> });
  const routeTree = root.addChildren([createRoute({ getParentRoute: () => root, path: "$" })]);
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/"] }) });
  await router.load();
  const { user } = renderWithQueries(<RouterProvider router={router as never} />);
  expect(await screen.findByText("Add an AI provider key to chat.")).toBeDefined();
  requests.length = 0;
  await user.click(screen.getByRole("link", { name: "Set up AI" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/settings/ai"));
  expect(requests).toEqual([]);
});
