import { act, answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { useState } from "react";
import { useExperiment } from "../../ui/queries/experiments";
import { TuneSetupChat } from "../../ui/tunes/TuneSetupChat";
import { openPage } from "../support/setups-page";

afterEach(() => mock.restore());

test("a race engineer reply shows while it is still coming in, then the finished turn is read again", async () => {
  let reply!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start: (controller) => { reply = controller; } });
  const push = (...parts: object[]) => reply.enqueue(new TextEncoder().encode(parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join("")));
  const calls = answerRequests({
    "GET /api/experiments/5/chat": () => ({ messages: [] }),
    "GET /api/chats/tune-session-5/generations": () => ({ activeThreadId: "tune-session-5", generations: [{ threadId: "tune-session-5", generation: 1, active: true }] }),
    "POST /api/experiments/5/chat": () => new Response(stream, { headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } }),
  });
  const { user, queryClient } = await openPage(() => <TuneSetupChat sessionId={5} headVersionId={31} keyTerms={[null]} />);
  act(() => { queryClient.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, chatProvider: "openai-compatible", chatModel: "local", localEndpoint: "http://127.0.0.1:9/v1" }); });
  queryClient.setQueryData(["experiment-tests", 5], []);
  await user.type(await screen.findByRole("textbox", { name: "Message input" }), "Stream this reply{Enter}");
  await waitFor(() => expect(calls.some(({ method }) => method === "POST")).toBe(true));
  expect(calls.find(({ method }) => method === "POST")!.body).toMatchObject({ headVersionId: 31 });

  await act(async () => push(
    { type: "start", messageId: "reply" }, { type: "tool-input-start", toolCallId: "tool", toolName: "preview_change" }, { type: "tool-input-available", toolCallId: "tool", toolName: "preview_change", input: {} },
    { type: "tool-output-available", toolCallId: "tool", output: { summary: "preview ready" } }, { type: "text-start", id: "text" }, { type: "text-delta", id: "text", delta: "First chunk" },
  ));
  expect(await screen.findByText("First chunk")).toBeDefined();
  expect(screen.getByRole("button", { name: "Stop generating" })).toBeDefined();
  expect(queryClient.getQueryState(["experiment-tests", 5])!.isInvalidated).toBe(false);

  await act(async () => {
    push({ type: "text-delta", id: "text", delta: " second chunk" }, { type: "text-end", id: "text" }, { type: "finish", finishReason: "stop" });
    reply.close();
  });
  expect(await screen.findByText("First chunk second chunk")).toBeDefined();
  expect(await screen.findByRole("button", { name: "Send message" })).toBeDefined();
  expect(queryClient.getQueryState(["experiment-tests", 5])!.isInvalidated).toBe(true);
});

test("a message refused for an old version stays on screen, and the next one uses the version loaded since", async () => {
  const calls = answerRequests({
    "GET /api/experiments/5/chat": () => ({ messages: [] }),
    "POST /api/experiments/5/chat": () => Response.json({ code: "stale_experiment_head" }, { status: 409 }),
  });
  const { user, queryClient } = await openPage(function Page() {
    const [head, setHead] = useState(31);
    return <TuneSetupChat sessionId={5} headVersionId={head} keyTerms={[]} onStaleHead={() => setHead(32)} />;
  });
  act(() => { queryClient.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, chatProvider: "openai-compatible", chatModel: "local", localEndpoint: "http://127.0.0.1:9/v1" }); });
  const sentVersions = () => calls.filter(({ method }) => method === "POST").map(({ body }) => body.headVersionId);
  await user.type(await screen.findByRole("textbox", { name: "Message input" }), "Try less wing{Enter}");
  expect(await screen.findByText(/^Experiment version changed/)).toBeDefined();
  expect(screen.getByText("Try less wing")).toBeDefined();
  await user.type(screen.getByRole("textbox", { name: "Message input" }), "Once more{Enter}");
  await waitFor(() => expect(sentVersions()).toEqual([31, 32]));
});

test("a turn that checks out a new version mid-reply keeps the reply while it streams and after the chat reopens", async () => {
  let reply!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start: (controller) => { reply = controller; } });
  const push = (...parts: object[]) => reply.enqueue(new TextEncoder().encode(parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join("")));
  const savedChat = Promise.withResolvers<{ messages: object[] }>();
  let headVersionId = 31;
  const calls = answerRequests({
    "GET /api/experiments/5": () => ({ id: 5, headVersionId }),
    "GET /api/experiments/5/chat": () => headVersionId === 31 ? { messages: [] } : savedChat.promise,
    "GET /api/chats/tune-session-5/generations": () => ({ activeThreadId: "tune-session-5", generations: [{ threadId: "tune-session-5", generation: 1, active: true }] }),
    "POST /api/experiments/5/chat": () => new Response(stream, { headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } }),
  });
  const { user, queryClient } = await openPage(() => {
    const { data } = useExperiment(5);
    return data ? <><p>Version {data.headVersionId}</p><TuneSetupChat sessionId={5} headVersionId={data.headVersionId} keyTerms={[]} /></> : null;
  });
  act(() => { queryClient.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, chatProvider: "openai-compatible", chatModel: "local", localEndpoint: "http://127.0.0.1:9/v1" }); });
  await user.type(await screen.findByRole("textbox", { name: "Message input" }), "Record the drill{Enter}");
  await waitFor(() => expect(calls.some(({ method }) => method === "POST")).toBe(true));
  await act(async () => push({ type: "start", messageId: "reply" }, { type: "text-start", id: "text" }, { type: "text-delta", id: "text", delta: "The drill" }));
  expect(await screen.findByText("The drill")).toBeDefined();

  headVersionId = 32;
  await act(async () => { await queryClient.invalidateQueries({ queryKey: ["experiment", 5] }); });
  expect(await screen.findByText("Version 32")).toBeDefined();
  expect(screen.getByText("The drill")).toBeDefined();

  await act(async () => {
    push({ type: "text-delta", id: "text", delta: " is ready" }, { type: "text-end", id: "text" }, { type: "finish", finishReason: "stop" });
    reply.close();
  });
  expect(await screen.findByText("The drill is ready")).toBeDefined();
  await act(async () => savedChat.resolve({ messages: [{ id: "saved", role: "assistant", parts: [{ type: "text", text: "Saved: the drill is ready" }] }] }));
  expect(await screen.findByText("Saved: the drill is ready")).toBeDefined();
});
