import { answerRequests, renderWithQueries, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import type { ChatLapSummary, ChatRow } from "@raceiq/shared/integrations/ai/chat-list";
import { ChatList } from "../../src/components/chats/ChatList";
import { ChatsPage } from "../../src/components/chats/ChatsPage";
import { renderPage, serverError } from "../support/app-page";

const lap = (id: number, extra: Partial<ChatLapSummary> = {}): ChatLapSummary => ({
  id, sessionId: 40, lapNumber: id - 4, lapTime: 85.5 + id, isValid: true, carName: `Car ${id}`, trackName: "Monza", carId: `car-${id}`, trackId: "track-1", gameId: "acc",
  processing: { state: "ready", stage: null, error: null }, ...extra,
});
const at = (hour: number, day = 21) => ({ createdAt: "2026-09-01T12:00:00.000Z", updatedAt: `2026-09-${day}T${hour}:00:00.000Z` });
const lapChat: ChatRow = { threadId: "lap-7", type: "analyse", question: "Where do I brake too early?", lapIds: [7], laps: [lap(7)], trackName: "Monza", ...at(15) };
const compareChat: ChatRow = { threadId: "compare-7-8", type: "compare", question: "Why is the other lap quicker?", lapIds: [7, 8], laps: [lap(7), lap(8)], trackName: "Monza", ...at(14) };
const tuneChat: ChatRow = {
  threadId: "tune-session-5", type: "tune", question: null, lapIds: [], laps: [], trackName: "Spa",
  tune: { id: 5, seq: 1, name: "Wing test", carName: "GT3", trackId: "track-2", gameId: "acc" }, ...at(13),
};
const chats = [lapChat, compareChat, tuneChat];

const provider = { chatProvider: "openai-compatible", chatModel: "local", localEndpoint: "http://127.0.0.1:9/v1" };
const saved = (id: string, question: string, answer: string) => ({
  messages: [{ id: `${id}-q`, role: "user", parts: [{ type: "text", text: question }] }, { id: `${id}-a`, role: "assistant", parts: [{ type: "text", text: answer }] }],
});
const conversations = {
  "GET /api/laps/7/chat": () => saved("lap", "Lap question", "Lap answer"),
  "GET /api/laps/7/compare/8/chat": () => saved("compare", "Compare question", "Compare answer"),
  "GET /api/experiments/5/chat": () => saved("tune", "Tune question", "Tune answer"),
  "GET /api/experiments/5": () => ({ id: 5, headVersionId: 31 }),
};
const answerStream = () => new Response(
  [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "New answer" }, { type: "text-end", id: "t" }, { type: "finish" }].map((part) => `data: ${JSON.stringify(part)}\n\n`).join("") + "data: [DONE]\n\n",
  { headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } },
);

const open = (search = "", settings: Record<string, unknown> = provider) => renderPage(ChatsPage, { path: `/acc/chats${search}`, gameId: "acc", settings });
const row = (threadId: string) => screen.findByTestId(`chat-row-${threadId}`);
const pick = async (user: Awaited<ReturnType<typeof open>>["user"], threadId: string) => user.click(within(await row(threadId)).getAllByRole("button")[0]);
const messageBox = () => screen.queryByRole("textbox", { name: m.ai_chat_message_input() });

afterEach(() => mock.restore());

test("says it is loading, then offers ways to start a first chat", async () => {
  const { promise, resolve } = Promise.withResolvers<object>();
  answerRequests({ "GET /api/chats": () => promise });
  await open();
  expect(screen.getByText(m.common_loading())).toBeDefined();
  resolve({ chats: [] });
  expect(await screen.findByText(m.chats_empty_title())).toBeDefined();
  expect(screen.getByRole("link", { name: m.chats_choose_lap() }).getAttribute("href")).toBe("/acc/sessions");
  expect(screen.getByRole("link", { name: m.chats_compare_laps() }).getAttribute("href")).toBe("/acc/compare");
});

test("a list that failed to load can be loaded again, and stays when a later refresh fails", async () => {
  let fails = true;
  const requests = answerRequests({ ...conversations, "GET /api/chats": () => (fails ? serverError() : { chats }) });
  const { user, queryClient } = await open();
  expect(await screen.findByText(m.chats_load_failed())).toBeDefined();
  expect(screen.queryByText(m.chats_empty_title())).toBeNull();
  fails = false;
  await user.click(screen.getByRole("button", { name: m.label_retry() }));
  expect(await row("lap-7")).toBeDefined();
  expect(requests.find(({ path }) => path === "/api/chats")!.search.get("gameId")).toBe("acc");

  fails = true;
  await queryClient.invalidateQueries({ queryKey: ["chats"] });
  expect(await screen.findByText(m.chats_load_failed())).toBeDefined();
  expect(screen.getByTestId("chat-row-lap-7")).toBeDefined();
});

test("chats are grouped by the day of their last message and named by their first question", () => {
  const noop = () => {};
  const older: ChatRow = { ...compareChat, threadId: "compare-7-9", question: null, ...at(12, 20) };
  renderWithQueries(<ChatList rows={[lapChat, older]} now={new Date("2026-09-21T16:00:00.000Z")} search="" filter="all" onSearch={noop} onFilter={noop} onSelect={noop} onDelete={noop} />);
  expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual([m.home_period_today(), m.logbook_yesterday()]);
  expect(within(screen.getByTestId("chat-row-lap-7")).getByText("Where do I brake too early?")).toBeDefined();
  expect(within(screen.getByTestId("chat-row-lap-7")).getByText("Monza, lap 3")).toBeDefined();
  expect(within(screen.getByTestId("chat-row-compare-7-9")).getByText("Monza, laps 3 and 4")).toBeDefined();
});

test("search and type narrow the list while the open chat stays", async () => {
  answerRequests({ ...conversations, "GET /api/chats": () => ({ chats }) });
  const { user } = await open();
  expect(await screen.findByText("Lap answer")).toBeDefined();
  const listed = () => screen.queryAllByTestId(/^chat-row-/).map((item) => item.dataset.testid);
  const search = screen.getByRole("searchbox", { name: m.chats_search() });
  for (const [text, found] of [
    ["quicker", ["chat-row-compare-7-8"]], ["spa", ["chat-row-tune-session-5"]], ["car 8", ["chat-row-compare-7-8"]],
    ["wing", ["chat-row-tune-session-5"]], ["lap 3 brake", ["chat-row-lap-7"]], ["1:33.500", ["chat-row-compare-7-8"]],
  ] as const) {
    await user.clear(search);
    await user.type(search, text);
    expect(listed()).toEqual([...found]);
  }
  await user.clear(search);
  await user.click(screen.getByRole("button", { name: m.nav_experiments() }));
  expect(listed()).toEqual(["chat-row-tune-session-5"]);
  await user.type(search, "nothing like this");
  expect(screen.getByText(m.chats_no_match())).toBeDefined();
  expect(screen.getByText("Lap answer")).toBeDefined();
  await user.click(screen.getByRole("button", { name: m.chats_show_all() }));
  expect(listed()).toHaveLength(3);
});

test("the newest chat shows first, and the address names the chat that was picked", async () => {
  answerRequests({ ...conversations, "GET /api/chats": () => ({ chats }) });
  const { user, router } = await open();
  expect(await screen.findByText("Lap answer")).toBeDefined();
  await pick(user, "compare-7-8");
  expect(await screen.findByText("Compare answer")).toBeDefined();
  expect(router.state.location.search).toEqual({ chat: "compare-7-8" });
  await user.click(screen.getByRole("button", { name: m.common_back() }));
  await waitFor(() => expect(router.state.location.search).toEqual({}));
});

test("a link opens its chat, and an unknown chat is dropped from the address", async () => {
  answerRequests({ ...conversations, "GET /api/chats": () => ({ chats }) });
  const linked = await open("?chat=tune-session-5");
  expect(await screen.findByText("Tune answer")).toBeDefined();
  linked.unmount();
  const { router } = await open("?chat=lap-999");
  expect(await screen.findByText("Lap answer")).toBeDefined();
  await waitFor(() => expect(router.state.location.search).toEqual({}));
});

test("a chat that gets a newer message does not replace the one being read", async () => {
  let listed = chats;
  answerRequests({ ...conversations, "GET /api/chats": () => ({ chats: listed }) });
  const { queryClient } = await open();
  expect(await screen.findByText("Lap answer")).toBeDefined();
  listed = [{ ...compareChat, ...at(18) }, lapChat, tuneChat];
  await queryClient.invalidateQueries({ queryKey: ["chats"] });
  await waitFor(() => expect(screen.getAllByTestId(/^chat-row-/)[0].dataset.testid).toBe("chat-row-compare-7-8"));
  expect(screen.getByText("Lap answer")).toBeDefined();
});

test("Open leads back to where each chat was held", async () => {
  answerRequests({ ...conversations, "GET /api/chats": () => ({ chats }) });
  for (const [threadId, label, address] of [
    ["lap-7", m.chats_open_lap({ lap: "3" }), { pathname: "/acc/sessions/40/replay/7", search: { ai: 1 } }],
    ["compare-7-8", m.chats_open_comparison(), { pathname: "/acc/compare", search: { track: "track-1", carA: "car-7", carB: "car-8", lapA: 7, lapB: 8, ai: 1 } }],
    ["tune-session-5", m.chats_open_experiment(), { pathname: "/acc/experiments/5" }],
  ] as const) {
    const page = await open(`?chat=${threadId}`);
    await page.user.click(await screen.findByRole("button", { name: label }));
    await waitFor(() => expect(page.router.state.location).toMatchObject(address));
    page.unmount();
  }
});

test("the lap card shows both laps and up to five other chats on the track", async () => {
  const others = [1, 2, 3, 4, 5, 6].map((n): ChatRow => ({ ...lapChat, threadId: `lap-${100 + n}`, question: `Other question ${n}` }));
  answerRequests({ ...conversations, "GET /api/chats": () => ({ chats: [compareChat, ...others, tuneChat] }) });
  const { user } = await open();
  expect(await screen.findByText("1:32.500")).toBeDefined();
  expect(screen.getByText("1:33.500")).toBeDefined();
  const more = screen.getByRole("heading", { name: m.chats_more_on_track() }).parentElement!;
  expect(within(more).getAllByRole("button").map((button) => button.firstElementChild!.textContent)).toEqual(others.slice(0, 5).map(({ question }) => question!));
  await pick(user, "tune-session-5");
  await waitFor(() => expect(screen.queryByRole("heading", { name: m.chats_more_on_track() })).toBeNull());
});

test("a chat about a deleted lap can only be read", async () => {
  const gone: ChatRow = { ...lapChat, laps: [], trackName: "" };
  answerRequests({ ...conversations, "GET /api/chats": () => ({ chats: [gone] }) });
  await open("", {});
  expect(await screen.findByText("Lap answer")).toBeDefined();
  expect(screen.getByText(m.chats_note_lap_deleted())).toBeDefined();
  expect(messageBox()).toBeNull();
  expect(screen.queryByRole("button", { name: m.ai_chat_refresh() })).toBeNull();
  expect(screen.queryByRole("link", { name: m.ai_chat_setup_ai() })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Open lap/ })).toBeNull();
});

test("a comparison that lost one lap still shows the other", async () => {
  answerRequests({ ...conversations, "GET /api/chats": () => ({ chats: [{ ...compareChat, laps: [lap(8)] }] }) });
  await open();
  expect(await screen.findByText("Compare answer")).toBeDefined();
  expect(screen.getByText(m.chats_note_one_deleted())).toBeDefined();
  expect(messageBox()).toBeNull();
  expect(screen.getByText("1:33.500")).toBeDefined();
  expect(screen.getByText(m.chats_lap_deleted())).toBeDefined();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: m.chats_open_comparison() }).disabled).toBe(true);
});

test("without an AI provider a chat can be read, with a way to set one up", async () => {
  answerRequests({ ...conversations, "GET /api/chats": () => ({ chats }) });
  await open("", {});
  expect(await screen.findByText("Lap answer")).toBeDefined();
  expect(screen.getByRole("link", { name: m.ai_chat_setup_ai() })).toBeDefined();
  expect(messageBox()).toBeNull();
});

test("a lap that is still processing can be read but not opened or asked about", async () => {
  const processing = { state: "queued", stage: null, error: null } as unknown as ChatLapSummary["processing"];
  answerRequests({ ...conversations, "GET /api/chats": () => ({ chats: [{ ...lapChat, laps: [lap(7, { processing })] }] }) });
  await open();
  expect(await screen.findByText("Lap answer")).toBeDefined();
  expect(messageBox()).toBeNull();
  expect(screen.getAllByText(m.recording_processing_queued()).length).toBeGreaterThan(0);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: m.chats_open_lap({ lap: "3" }) }).disabled).toBe(true);
});

test("coming back to a chat shows the turn that was added since", async () => {
  let answer = "First answer";
  answerRequests({ ...conversations, "GET /api/chats": () => ({ chats }), "GET /api/laps/7/chat": () => saved("lap", "Lap question", answer) });
  const { user } = await open();
  expect(await screen.findByText("First answer")).toBeDefined();
  await pick(user, "compare-7-8");
  expect(await screen.findByText("Compare answer")).toBeDefined();
  answer = "Later answer";
  await pick(user, "lap-7");
  expect(await screen.findByText("Later answer")).toBeDefined();
});

test("sending a message loads the list again", async () => {
  const requests = answerRequests({ ...conversations, "GET /api/chats": () => ({ chats }), "POST /api/laps/7/chat": answerStream });
  const { user } = await open();
  const loads = () => requests.filter(({ path }) => path === "/api/chats").length;
  await user.type(await screen.findByRole("textbox", { name: m.ai_chat_message_input() }), "And the exit?{Enter}");
  expect(await screen.findByText("New answer")).toBeDefined();
  await waitFor(() => expect(loads()).toBeGreaterThan(1));
});

test("a chat cleared in its own menu leaves the list", async () => {
  let listed = chats;
  answerRequests({ ...conversations, "GET /api/chats": () => ({ chats: listed }), "DELETE /api/laps/7/chat": () => { listed = [compareChat, tuneChat]; return { ok: true }; } });
  const { user, router } = await open("?chat=lap-7");
  expect(await screen.findByText("Lap answer")).toBeDefined();
  await user.click(screen.getByRole("button", { name: m.ai_chat_actions() }));
  await user.click(await screen.findByRole("menuitem", { name: m.ai_chat_clear() }));
  await waitFor(() => expect(screen.queryByTestId("chat-row-lap-7")).toBeNull());
  await waitFor(() => expect(router.state.location.search).toEqual({}));
  expect(await screen.findByText("Compare answer")).toBeDefined();
});

test("an experiment chat waits for the current version, sends it, and loads it again when it is refused", async () => {
  const first = Promise.withResolvers<object>();
  let current: () => unknown = () => first.promise;
  const requests = answerRequests({
    ...conversations,
    "GET /api/chats": () => ({ chats: [tuneChat] }),
    "GET /api/experiments/5": () => current(),
    "POST /api/experiments/5/chat": ({ body }) => (body.headVersionId === 32 ? answerStream() : Response.json({ code: "stale_experiment_head" }, { status: 409 })),
  });
  const { user } = await open();
  expect(await screen.findByText("Tune answer")).toBeDefined();
  expect(messageBox()).toBeNull();
  current = () => ({ id: 5, headVersionId: 32 });
  first.resolve({ id: 5, headVersionId: 31 });

  await user.type(await screen.findByRole("textbox", { name: m.ai_chat_message_input() }), "Try less wing{Enter}");
  expect(await screen.findByText(m.ai_chat_experiment_head_stale())).toBeDefined();
  await waitFor(() => expect(requests.filter(({ path }) => path === "/api/experiments/5").length).toBeGreaterThan(1));
  expect(screen.getByText("Try less wing")).toBeDefined();
  await user.type(screen.getByRole("textbox", { name: m.ai_chat_message_input() }), "Once more{Enter}");
  expect(await screen.findByText("New answer")).toBeDefined();
  const sent = requests.filter(({ method }) => method === "POST").map(({ body }) => body);
  expect(sent.map(({ headVersionId }) => headVersionId)).toEqual([31, 32]);
  expect(sent.some((body) => "extendedContext" in body)).toBe(false);
});

test("an experiment that fails to load can be loaded again before asking", async () => {
  let fails = true;
  answerRequests({ ...conversations, "GET /api/chats": () => ({ chats: [tuneChat] }), "GET /api/experiments/5": () => (fails ? serverError() : { id: 5, headVersionId: 31 }) });
  const { user } = await open();
  expect(await screen.findByText(m.chats_experiment_failed())).toBeDefined();
  expect(screen.getByText("Tune answer")).toBeDefined();
  expect(messageBox()).toBeNull();
  fails = false;
  await user.click(screen.getByRole("button", { name: m.label_retry() }));
  expect(await screen.findByRole("textbox", { name: m.ai_chat_message_input() })).toBeDefined();
});

test("a chat is deleted only after the driver confirms, and the next one opens", async () => {
  let listed = chats;
  const requests = answerRequests({
    ...conversations,
    "GET /api/chats": () => ({ chats: listed }),
    "DELETE /api/chats/compare-7-8": () => { listed = [lapChat, tuneChat]; return { ok: true }; },
  });
  const deleted = () => requests.filter(({ method }) => method === "DELETE").length;
  const { user, router } = await open("?chat=compare-7-8");
  expect(await screen.findByText("Compare answer")).toBeDefined();
  await user.click(within(await row("compare-7-8")).getByTitle(m.chats_delete_title()));
  await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: m.common_cancel() }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(deleted()).toBe(0);

  await user.click(within(screen.getByRole("region", { name: m.ai_chat_title() })).getByTitle(m.chats_delete_title()));
  await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: m.common_delete() }));
  await waitFor(() => expect(screen.queryByTestId("chat-row-compare-7-8")).toBeNull());
  expect(deleted()).toBe(1);
  expect(await screen.findByText("Tune answer")).toBeDefined();
  expect(router.state.location.search).toEqual({ chat: "tune-session-5" });
});

test("a chat that could not be deleted stays and says so", async () => {
  answerRequests({ ...conversations, "GET /api/chats": () => ({ chats }), "DELETE /api/chats/lap-7": serverError });
  const { user } = await open();
  await user.click(within(await row("lap-7")).getByTitle(m.chats_delete_title()));
  await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: m.common_delete() }));
  expect(await screen.findByText(m.chats_delete_failed())).toBeDefined();
  expect(screen.getByTestId("chat-row-lap-7")).toBeDefined();
});
