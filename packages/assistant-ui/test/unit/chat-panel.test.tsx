import { renderWithQueries, screen, testQueryClient, type UserEvent, waitFor } from "@raceiq/test-dom";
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
];
const eventStream = (parts: object[]) => parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join("") + "data: [DONE]\n\n";
const comparison = (lapA: number, lapB: number) => ({
  ok: true, lapA: { lapId: lapA, lapNumber: lapA, lapTime: 90 }, lapB: { lapId: lapB, lapNumber: lapB, lapTime: 90.2 }, timeDeltaSec: -0.2,
  corners: [{ label: "T1", deltaSeconds: -0.2, timeA: 5, timeB: 5.2 }],
});

const controlLabels = new Proxy({}, { get: (_labels, name) => () => String(name) }) as ControlLabels;

let reply: object[];
let compacted: boolean;
let prompts: string[];
let localModels: object;

const staticReplies = (): Record<string, object> => ({
  "/api/ai-models": localModels,
  "/api/ai-chat-pricing": { fetchedAt: 1_790_000_000_000, models: { "gpt-6.2-sol": { input: 2, cachedInput: 0.1, output: 10 } } },
});

beforeEach(() => {
  reply = stream;
  compacted = false;
  prompts = [];
  localModels = {};
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), "http://localhost");
    if (pathname === "/api/experiments/5/chat" && init?.method === "POST") {
      prompts.push(String(init.body));
      return new Response(eventStream(reply), { headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } });
    }
    if (pathname === `/api/chats/${THREAD}/compact`) {
      compacted = true;
      return Response.json({ generation: 2 });
    }
    if (pathname === `/api/chats/${THREAD}/generations`) {
      const generations = [{ threadId: THREAD, generation: 1, active: !compacted }, { threadId: `${THREAD}~g2`, generation: 2, active: true }];
      return Response.json({ activeThreadId: compacted ? `${THREAD}~g2` : THREAD, generations: compacted ? generations : generations.slice(0, 1) });
    }
    return Response.json(staticReplies()[pathname] ?? { status: "none" });
  }, { preconnect: fetch.preconnect }));
});

afterEach(() => mock.restore());

async function open(props: Partial<ComponentProps<typeof ChatPanel>> = {}, settings: object = {}, messages = history) {
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, {
    ...DEFAULT_DISPLAY_SETTINGS, chatProvider: "chatgpt-subscription", chatModel: "gpt-6.2-sol", chatSubscriptionReasoningLevel: "high", chatGptSubscriptionConnected: true, ...settings,
  });
  const routeTree = createRootRoute({
    component: () => <ChatPanel kind="experiment" api="/api/experiments/5/chat" compactThreadId={THREAD} historyQueryKey={["chat", 5]} fetchHistory={async (generation) => generation ? [] : messages} {...props} />,
  });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: ["/"] }) });
  await router.load();
  const page = renderWithQueries(<ControlLabelsProvider labels={controlLabels}><RouterProvider router={router as never} /></ControlLabelsProvider>, queryClient);
  await screen.findByText("Saved reply");
  return page;
}

async function sendPrompt(user: UserEvent, prompt: string) {
  await user.type(screen.getByRole("textbox", { name: m.ai_chat_message_input() }), prompt);
  await user.click(screen.getByRole("button", { name: m.ai_chat_send_message() }));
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
  await sendPrompt(user, "Explain this setup");
  expect(await screen.findByText("Streamed reply")).toBeDefined();
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain("Explain this setup");
  await waitFor(() => expect(thoughtTimes()).toEqual(["Thought for 112 ms", "Thought for 154 ms"]));
  expect(await screen.findByText("Estimated API cost: $0.00205")).toBeDefined();
  expect(screen.getByText("1k / 922k")).toBeDefined();

  expect(screen.queryByRole("button", { name: m.ai_chat_compact_new_chat() })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Chat actions" }));
  await user.click(await screen.findByRole("menuitem", { name: m.ai_chat_compact_new_chat() }));
  expect(await screen.findByText("Chat 2/2")).toBeDefined();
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

test("a lap comparison shows its card without opening the tool calls, both saved and streamed", async () => {
  const { user } = await open({}, {}, [...history, {
    id: "compared", role: "assistant",
    parts: [{ type: "tool-compare_laps", toolCallId: "saved", state: "output-available", input: {}, output: comparison(4, 7) }, { type: "text", text: "Lap 4 is faster" }],
  } as UIMessage]);
  expect(await screen.findByRole("region", { name: "Lap 4 against Lap 7" })).toBeDefined();

  reply = [
    { type: "tool-input-available", toolCallId: "live", toolName: "compare_laps", input: {} },
    { type: "tool-output-available", toolCallId: "live", output: comparison(8, 9) },
    ...stream,
  ];
  await sendPrompt(user, "Compare laps 8 and 9");
  expect(await screen.findByRole("region", { name: "Lap 8 against Lap 9" })).toBeDefined();
});

test.each([
  ["the chosen option", { allowedOptions: ["on", "off"], default: "on", selectable: ["on", "off"] }, "off", "Reasoning level: Off"],
  ["the model default", { allowedOptions: ["on", "off"], default: "on", selectable: ["on", "off"] }, null, "Reasoning level: Model default"],
  ["nothing for a model without thinking options", null, null, null],
] as const)("the footer of a chat on a local model names %s", async (_name, reasoning, option, label) => {
  const localEndpoint = "http://localhost:1234/v1";
  localModels = { "openai-compatible": [{ id: "qwen", name: "qwen", contextLength: 8000, reasoning }] };
  await open({}, {
    chatProvider: "openai-compatible", chatModel: "qwen", localEndpoint,
    chatLocalReasoning: option && { endpoint: localEndpoint, model: "qwen", option },
  });
  await screen.findByText(/\/ 8/);
  if (label) expect(await screen.findByText(label)).toBeDefined();
  else expect(screen.queryByText(/Reasoning level/)).toBeNull();
});
