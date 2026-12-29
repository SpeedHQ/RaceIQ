import { renderWithQueries, screen } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { uiStore } from "@raceiq/client-platform/stores/ui";
import { AiPanel } from "../../ui/ai/AiPanel";

afterEach(() => { mock.restore(); });

test("without an AI provider the panel says so, and its button leads to the setup instead of an analysis", async () => {
  const requests: string[] = [];
  spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(`${init?.method ?? "GET"} ${input instanceof Request ? input.url : input}`);
    return Response.json({}, { status: 404 });
  }) as typeof fetch);
  const { user } = renderWithQueries(<AiPanel lapId={7} carName="Fixture Car" trackName="Fixture Ring" segments={null} />);
  expect(await screen.findByText("Add an AI provider key to chat.")).toBeDefined();
  const before = uiStore.get();
  requests.length = 0;
  await user.click(screen.getAllByRole("button", { name: "Set up AI" })[0]!);
  expect(uiStore.get()).not.toEqual(before);
  expect(requests).toEqual([]);
});
