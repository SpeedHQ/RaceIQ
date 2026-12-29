import { answerRequests, renderWithQueries, screen, testQueryClient, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { type ControlLabels, ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { AiPanel } from "../../ui/ai/AiPanel";

const OLDER = "Generated from older lap evidence. Regenerate for an up-to-date report.";
const REDETECTED = "This report was generated before the lap was re-detected. Regenerate for an up-to-date report.";
const controlLabels = new Proxy({}, { get: (_labels, name) => () => String(name) }) as ControlLabels;

const report = (verdict: string) => JSON.stringify({ verdict, pace: [], handling: [], corners: [], technique: [], setup: [] });
const events = (...lines: object[]) => new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });
const reply = (text: string) => new Response(
  [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: text }, { type: "text-end", id: "t" }, { type: "finish" }].map((part) => `data: ${JSON.stringify(part)}\n\n`).join("") + "data: [DONE]\n\n",
  { headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } },
);

afterEach(() => mock.restore());

async function open({ saved, run }: { saved?: object; run?: () => Response }) {
  const calls = answerRequests({
    "POST /api/laps/7/analyse": (call) => call.search.has("cacheOnly") ? Response.json(saved ?? { analysis: null, cached: false }) : run!(),
    "GET /api/laps/7/analyse/status": { status: "none" },
    "GET /api/laps/7/chat": { messages: [] },
    "POST /api/laps/7/chat": () => reply("Brake later into turn 3"),
    "GET /api/chats/lap-7/generations": { activeThreadId: "lap-7", generations: [{ threadId: "lap-7", generation: 1, active: true }] },
  });
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, aiProvider: "openai", aiModel: "fixture", openaiApiKeySet: true, chatProvider: "openai", chatModel: "fixture" });
  const routeTree = createRootRoute({ component: () => <AiPanel lapId={7} carName="Fixture car" trackName="Fixture Ring" panelOpen /> });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/"] }) });
  await router.load();
  const { user } = renderWithQueries(<ControlLabelsProvider labels={controlLabels}><RouterProvider router={router as never} /></ControlLabelsProvider>, queryClient);
  const runs = () => calls.filter((call) => call.method === "POST" && call.path === "/api/laps/7/analyse" && !call.search.has("cacheOnly"));
  return { user, runs };
}

const summary = () => screen.findByRole("button", { name: /Analysis complete/ });
const notices = (text: string) => screen.queryAllByRole("status").filter((status) => status.textContent!.includes(text));

test("an outdated report says so in the panel and in the report, and regenerating replaces it", async () => {
  const { user, runs } = await open({
    saved: { analysis: report("Written from older evidence"), cached: true, outdated: true },
    run: () => events({ type: "ping" }, { type: "result", analysis: report("Written from current evidence"), cached: false }),
  });
  await summary();
  expect(notices(OLDER)).toHaveLength(1);
  await user.click(await summary());
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText("Written from older evidence")).toBeDefined();

  await user.click(within(dialog.getByText(OLDER).closest<HTMLElement>("[role=status]")!).getByRole("button", { name: "Regenerate" }));
  expect(await screen.findByText("Written from current evidence")).toBeDefined();
  expect(runs().map((call) => call.search.get("regenerate"))).toEqual(["true"]);
  expect(screen.queryAllByText(OLDER)).toEqual([]);
  expect(screen.queryByText("Written from older evidence")).toBeNull();
});

test("a report of a lap that was detected again is kept and gives that reason", async () => {
  const { user } = await open({ saved: { analysis: report("Written before the change"), cached: true, outdated: true, staleReason: "lap-redetected" } });
  await summary();
  expect(notices(REDETECTED)).toHaveLength(1);
  await user.click(await summary());
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText("Written before the change")).toBeDefined();
  expect(dialog.getByText(REDETECTED)).toBeDefined();
  expect(screen.queryAllByText(OLDER)).toEqual([]);
});

test("a failed regeneration keeps the outdated report and its notice, and offers to retry", async () => {
  const { user } = await open({
    saved: { analysis: report("Written from older evidence"), cached: true, outdated: true },
    run: () => events({ type: "error", message: "Model rejected the request" }),
  });
  await summary();
  await user.click(within(notices(OLDER)[0]!).getByRole("button", { name: "Regenerate" }));
  expect(await screen.findByText("Model rejected the request")).toBeDefined();
  expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
  expect(notices(OLDER)).toHaveLength(1);
  await user.click(await summary());
  expect(within(await screen.findByRole("dialog")).getByText("Written from older evidence")).toBeDefined();
});

test("the lap chat works without a report, and a failed analysis leaves the chat as it was", async () => {
  let available = false;
  const { user, runs } = await open({ run: () => available ? events({ type: "result", analysis: report("Clean lap"), cached: false }) : Response.json({ error: "Report unavailable" }, { status: 503 }) });
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message input" });
  await user.type(input, "Where do I lose time?");
  await user.click(screen.getByRole("button", { name: "Send message" }));
  expect(await screen.findByText("Brake later into turn 3")).toBeDefined();
  expect(runs()).toEqual([]);

  await user.click(screen.getByRole("button", { name: "Analyse Lap" }));
  expect(await screen.findByText("Report unavailable")).toBeDefined();
  expect(screen.getByText("Brake later into turn 3")).toBeDefined();

  available = true;
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await summary();
  expect(screen.getByText("Brake later into turn 3")).toBeDefined();
  await user.type(input, "Thanks");
  await waitFor(() => expect(input.value).toBe("Thanks"));
});
