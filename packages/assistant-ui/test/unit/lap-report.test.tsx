import { act, answerRequests, renderWithQueries, screen, testQueryClient, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { type ControlLabels, ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { useState } from "react";
import { AiPanel } from "../../ui/ai/AiPanel";
import { LapReport } from "../../ui/ai/LapReport";
import { useLapReport } from "../../ui/ai/useLapReport";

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

/** A page with a lap, its report button, and a chat panel that closes. */
function LapPage() {
  const [lapId, setLapId] = useState(7);
  const [chatOpen, setChatOpen] = useState(true);
  const lap = { lapId, carName: "Fixture car", trackName: "Fixture Ring", segments: null };
  return <>
    <button type="button" onClick={() => setLapId(8)}>Next lap</button>
    <button type="button" onClick={() => setChatOpen(false)}>Close chat</button>
    <LapReport {...lap} report={useLapReport(lapId)} onJumpToFrac={() => {}} />
    {chatOpen && <AiPanel {...lap} />}
  </>;
}

const PROVIDER = { aiProvider: "openai", aiModel: "fixture", openaiApiKeySet: true, chatProvider: "openai", chatModel: "fixture" };

async function open({ saved, run, settings = PROVIDER }: { saved?: object; run?: () => Response | Promise<Response>; settings?: object }) {
  const calls = answerRequests({
    "POST /api/laps/7/analyse": (call) => call.search.has("cacheOnly") ? Response.json(saved ?? { analysis: null, cached: false }) : run!(),
    "GET /api/laps/7/analyse/status": { status: "none" },
    "DELETE /api/laps/7/analyse": { ok: true },
    "POST /api/laps/8/analyse": { analysis: null, cached: false },
    "GET /api/laps/8/analyse/status": { status: "none" },
    "GET /api/laps/7/chat": { messages: [] },
    "POST /api/laps/7/chat": () => reply("Brake later into turn 3"),
    "GET /api/chats/lap-7/generations": { activeThreadId: "lap-7", generations: [{ threadId: "lap-7", generation: 1, active: true }] },
  });
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, ...settings } as typeof DEFAULT_DISPLAY_SETTINGS);
  const root = createRootRoute({ component: LapPage });
  const routeTree = root.addChildren([createRoute({ getParentRoute: () => root, path: "$" })]);
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/"] }) });
  await router.load();
  const { user } = renderWithQueries(<ControlLabelsProvider labels={controlLabels}><RouterProvider router={router as never} /></ControlLabelsProvider>, queryClient);
  const runs = () => calls.filter((call) => call.method === "POST" && call.path === "/api/laps/7/analyse" && !call.search.has("cacheOnly"));
  return { user, runs, calls, address: () => router.state.location.href };
}

const reportButton = () => screen.findByRole("button", { name: "Lap analysis" });
const notices = (text: string) => screen.queryAllByRole("status").filter((status) => status.textContent!.includes(text));

test("an outdated report says so on the page and in the report, and regenerating replaces it", async () => {
  const { user, runs } = await open({
    saved: { analysis: report("Written from older evidence"), cached: true, outdated: true },
    run: () => events({ type: "ping" }, { type: "result", analysis: report("Written from current evidence"), cached: false }),
  });
  await reportButton();
  expect(notices(OLDER)).toHaveLength(1);
  await user.click(await reportButton());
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
  await reportButton();
  expect(notices(REDETECTED)).toHaveLength(1);
  await user.click(await reportButton());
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
  await reportButton();
  await user.click(within(notices(OLDER)[0]!).getByRole("button", { name: "Regenerate" }));
  expect(await screen.findByText("Model rejected the request")).toBeDefined();
  expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
  expect(notices(OLDER)).toHaveLength(1);
  await user.click(await reportButton());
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
  await reportButton();
  expect(screen.getByText("Brake later into turn 3")).toBeDefined();
  await user.type(input, "Thanks");
  await waitFor(() => expect(input.value).toBe("Thanks"));
});

test("a report keeps running while the chat panel is closed, and its result shows on the page", async () => {
  const answer = Promise.withResolvers<Response>();
  const { user } = await open({ run: () => answer.promise });
  await user.click(await screen.findByRole("button", { name: "Analyse Lap" }));
  expect(await screen.findByText("Generating analysis…", { selector: "[role=status]" })).toBeDefined();
  await user.click(screen.getByRole("button", { name: "Close chat" }));
  answer.resolve(events({ type: "result", analysis: report("Clean lap"), cached: false }));
  await user.click(await reportButton());
  expect(within(await screen.findByRole("dialog")).getByText("Clean lap")).toBeDefined();
});

test("a report that finishes after the lap changed is not shown for the new lap", async () => {
  const answer = Promise.withResolvers<Response>();
  const { user, runs } = await open({ run: () => answer.promise });
  await user.click(await screen.findByRole("button", { name: "Analyse Lap" }));
  await waitFor(() => expect(runs()).toHaveLength(1));
  await user.click(screen.getByRole("button", { name: "Next lap" }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Analyse Lap" }).getAttribute("aria-disabled")).not.toBe("true");
  await act(async () => {
    answer.resolve(events({ type: "result", analysis: report("Lap 7 only"), cached: false }));
    await answer.promise;
  });
  expect(screen.getByRole("button", { name: "Analyse Lap" })).toBeDefined();
  expect(screen.queryByRole("button", { name: "Lap analysis" })).toBeNull();
});

test("deleting a report asks first, then offers the analysis again", async () => {
  const confirm = spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const { user, calls } = await open({ saved: { analysis: report("Clean lap"), cached: true } });
  await reportButton();
  const deletions = () => calls.filter((call) => call.method === "DELETE").map((call) => call.path);
  await user.click(screen.getByRole("button", { name: "Delete lap analysis" }));
  expect(deletions()).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Delete lap analysis" }));
  expect(await screen.findByRole("button", { name: "Analyse Lap" })).toBeDefined();
  expect(deletions()).toEqual(["/api/laps/7/analyse"]);
  expect(confirm).toHaveBeenCalledTimes(2);
});

test("without an AI provider the report button opens the AI settings and starts nothing", async () => {
  const { user, runs, address } = await open({ settings: {} });
  await user.click(await screen.findByRole("button", { name: "Analyse Lap" }));
  await waitFor(() => expect(address()).toBe("/settings/ai"));
  expect(runs()).toEqual([]);
});
