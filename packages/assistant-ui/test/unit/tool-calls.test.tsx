import { act, renderWithQueries, screen } from "@raceiq/test-dom";
import { AssistantRuntimeProvider, type ThreadMessageLike, useExternalStoreRuntime } from "@assistant-ui/react";
import { type ControlLabels, ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { TooltipProvider } from "@raceiq/client-ui/tooltip";
import { expect, test } from "bun:test";
import { useState } from "react";
import { Thread } from "../../ui/assistant-ui/thread";

type Parts = Exclude<ThreadMessageLike["content"], string>;
const controlLabels = new Proxy({}, { get: (_labels, name) => () => String(name) }) as ControlLabels;

const call = (toolName: string, outcome: { result?: string; isError?: boolean } = {}) => ({ type: "tool-call" as const, toolCallId: toolName, toolName, args: {}, argsText: "{}", ...outcome });
const answer = { type: "text" as const, text: "Brake later into turn 3" };
const turn = (content: Parts, status: ThreadMessageLike["status"]): ThreadMessageLike[] => [
  { id: "question", role: "user", content: "Where do I lose time?" },
  { id: "answer", role: "assistant", content, status },
];
const RUNNING = { type: "running" } as const;
const DONE = { type: "complete", reason: "stop" } as const;

function openChat(first: ThreadMessageLike[]) {
  let show: (messages: ThreadMessageLike[]) => void = () => {};
  function Chat() {
    const [messages, setMessages] = useState(first);
    show = setMessages;
    const runtime = useExternalStoreRuntime({ messages, isRunning: messages.at(-1)?.status?.type === "running", convertMessage: (message: ThreadMessageLike) => message, onNew: async () => {} });
    return <ControlLabelsProvider labels={controlLabels}><AssistantRuntimeProvider runtime={runtime}><TooltipProvider><Thread kind="lap" /></TooltipProvider></AssistantRuntimeProvider></ControlLabelsProvider>;
  }
  const { user } = renderWithQueries(<Chat />);
  return { user, update: (messages: ThreadMessageLike[]) => act(async () => show(messages)) };
}

const group = (name: string) => screen.findByRole("button", { name });
const isOpen = async (name: string) => (await group(name)).getAttribute("aria-expanded") === "true";

test("tool calls show while they run and fold away when the answer starts", async () => {
  const { update } = openChat(turn([call("get_corner_metrics")], RUNNING));
  expect(await isOpen("1 call")).toBe(true);
  expect(screen.getByRole("button", { name: "get_corner_metrics Running" })).toBeDefined();

  await update(turn([call("get_corner_metrics", { result: "ok" }), call("get_lap_times")], RUNNING));
  expect(await isOpen("2 calls")).toBe(true);
  expect(screen.getByRole("button", { name: "get_corner_metrics Used tool" })).toBeDefined();
  expect(screen.getByRole("button", { name: "get_lap_times Running" })).toBeDefined();

  await update(turn([call("get_corner_metrics", { result: "ok" }), call("get_lap_times", { result: "ok" }), answer], RUNNING));
  expect(await isOpen("2 calls")).toBe(false);
  await update(turn([call("get_corner_metrics", { result: "ok" }), call("get_lap_times", { result: "ok" }), answer], DONE));
  expect(await isOpen("2 calls")).toBe(false);
});

test("calls the reader folded away or opened stay that way", async () => {
  const { user, update } = openChat(turn([call("get_corner_metrics")], RUNNING));
  await user.click(await group("1 call"));
  await update(turn([call("get_corner_metrics", { result: "ok" }), call("get_lap_times")], RUNNING));
  expect(await isOpen("2 calls")).toBe(false);

  await user.click(await group("2 calls"));
  await update(turn([call("get_corner_metrics", { result: "ok" }), call("get_lap_times", { result: "ok" }), answer], DONE));
  expect(await isOpen("2 calls")).toBe(true);
});

test("a call that waits for approval stays in view", async () => {
  const { update } = openChat(turn([call("apply_setup")], RUNNING));
  await update(turn([call("apply_setup")], { type: "requires-action", reason: "tool-calls" }));
  expect(await isOpen("1 call")).toBe(true);
  expect(screen.getByRole("button", { name: "apply_setup Needs approval" }).getAttribute("aria-expanded")).toBe("true");
});

test("a failed call stays in view after the answer", async () => {
  const { update } = openChat(turn([call("get_lap_times")], RUNNING));
  await update(turn([call("get_lap_times", { result: "No such lap", isError: true }), answer], DONE));
  expect(await isOpen("1 call")).toBe(true);
  expect(screen.getByRole("button", { name: "get_lap_times Failed" })).toBeDefined();
});

test("calls of a saved answer start folded away", async () => {
  openChat(turn([call("get_lap_times", { result: "ok" }), answer], DONE));
  expect(await isOpen("1 call")).toBe(false);
});
