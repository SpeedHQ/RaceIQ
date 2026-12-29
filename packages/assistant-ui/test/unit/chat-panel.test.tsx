import { renderWithQueries, screen, testQueryClient, waitFor } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { type ControlLabels, ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { UIMessage } from "ai";
import type { ComponentProps } from "react";
import { ChatPanel } from "../../ui/ai-chat/ChatPanel";

const THREAD = "tune-session-5";
const history = [
  { id: "plain", role: "assistant", parts: [{ type: "text", text: "No reasoning recorded" }] },
  { id: "timed", role: "assistant", metadata: { reasoning: { durationMs: 112 } }, parts: [{ type: "reasoning", text: "" }, { type: "text", text: "Saved reply" }] },
] as UIMessage[];
const stream = [
  { type: "reasoning-start", id: "r" }, { type: "reasoning-end", id: "r" },
  { type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "Streamed reply" }, { type: "text-end", id: "t" },
  { type: "finish", messageMetadata: {
    reasoning: { durationMs: 154 },
    usage: { inputTokens: 1000, outputTokens: 100, totalTokens: 1100 },
    subscriptionUsage: [{ model: "gpt-6.2-sol", inputTokens: 1000, cachedInputTokens: 500, outputTokens: 100 }],
  } },
].map((part) => `data: ${JSON.stringify(part)}\n\n`).join("") + "data: [DONE]\n\n";

const controlLabels = new Proxy({}, { get: (_labels, name) => () => String(name) }) as ControlLabels;

let compacted: boolean;
let prompts: string[];

beforeEach(() => {
  compacted = false;
  prompts = [];
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), "http://localhost");
    if (pathname === "/api/experiments/5/chat" && init?.method === "POST") {
      prompts.push(String(init.body));
      return new Response(stream, { headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } });
    }
    if (pathname === `/api/chats/${THREAD}/compact`) {
      compacted = true;
      return Response.json({ generation: 2 });
    }
    if (pathname === `/api/chats/${THREAD}/generations`) {
      const generations = [{ threadId: THREAD, generation: 1, active: !compacted }, { threadId: `${THREAD}~g2`, generation: 2, active: true }];
      return Response.json({ activeThreadId: compacted ? `${THREAD}~g2` : THREAD, generations: compacted ? generations : generations.slice(0, 1) });
    }
    if (pathname === "/api/ai-chat-pricing") return Response.json({ fetchedAt: 1_790_000_000_000, models: { "gpt-6.2-sol": { input: 2, cachedInput: 0.1, output: 10 } } });
    return Response.json({ status: "none" });
  }, { preconnect: fetch.preconnect }));
});

afterEach(() => mock.restore());

async function open(props: Partial<ComponentProps<typeof ChatPanel>> = {}, settings: Record<string, unknown> = {}) {
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, {
    ...DEFAULT_DISPLAY_SETTINGS, chatProvider: "chatgpt-subscription", chatModel: "gpt-6.2-sol", chatSubscriptionReasoningLevel: "high", chatGptSubscriptionConnected: true, ...settings,
  });
  const routeTree = createRootRoute({
    component: () => <ChatPanel kind="experiment" api="/api/experiments/5/chat" compactThreadId={THREAD} historyQueryKey={["chat", 5]} fetchHistory={async (generation) => generation ? [] : history} {...props} />,
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/"] }) });
  await router.load();
  const page = renderWithQueries(<ControlLabelsProvider labels={controlLabels}><RouterProvider router={router as never} /></ControlLabelsProvider>, queryClient);
  await screen.findByText("Saved reply");
  return page;
}

const thoughtTimes = () => screen.queryAllByText(/^Thought for /).map((label) => label.textContent);

test("saved replies show how long the model thought, but open no empty reasoning", async () => {
  const { container } = await open();
  expect(thoughtTimes()).toEqual(["Thought for 112 ms"]);
  expect(container.querySelector('[data-slot="reasoning-trigger"]')).toBeNull();
  expect(screen.getByText("Reasoning level: High")).toBeDefined();
  expect(screen.getByText("8 / 922k")).toBeDefined();
});

test("a sent prompt gets its streamed reply with thinking time, tokens and cost, and compacting starts a fresh chat", async () => {
  const { user } = await open();
  const send = () => screen.getByRole<HTMLButtonElement>("button", { name: m.ai_chat_send_message() });
  expect(send().disabled).toBe(true);
  await user.type(screen.getByRole("textbox", { name: m.ai_chat_message_input() }), "Explain this setup");
  await user.click(send());
  expect(await screen.findByText("Streamed reply")).toBeDefined();
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain("Explain this setup");
  await waitFor(() => expect(thoughtTimes()).toEqual(["Thought for 112 ms", "Thought for 154 ms"]));
  expect(await screen.findByText("Estimated API cost: $0.00205")).toBeDefined();
  expect(screen.getByText("1k / 922k")).toBeDefined();

  expect(screen.queryByRole("button", { name: m.ai_chat_compact_new_chat() })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Chat actions" }));
  await user.click(await screen.findByRole("menuitem", { name: m.ai_chat_compact_new_chat() }));
  expect(await screen.findByText("gen 2/2")).toBeDefined();
  expect(screen.queryByText("Streamed reply")).toBeNull();
  expect(screen.queryByText(/^Estimated API cost/)).toBeNull();
});

test("a closed chat can be read without an AI provider, but nothing in it can be sent", async () => {
  const sendingActions = () => [m.ai_chat_refresh(), m.ai_chat_play_reply(), m.ai_voice_start(), m.ai_chat_send_message()].filter((name) => screen.queryAllByRole("button", { name }).length > 0);
  const opened = await open();
  expect(sendingActions()).toHaveLength(4);
  opened.unmount();

  await open({ closed: <p>Reading only</p> }, { chatProvider: "", chatModel: "" });
  expect(screen.getByText("Reading only")).toBeDefined();
  expect(screen.getByRole("button", { name: m.ai_chat_copy() })).toBeDefined();
  expect(sendingActions()).toEqual([]);
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByText(m.ai_chat_add_provider_key())).toBeNull();
});
