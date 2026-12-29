import { act, answerRequests, renderWithQueries, screen, testQueryClient, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { type ControlLabels, ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { useState } from "react";
import { ChatPanel } from "../../ui/ai-chat/ChatPanel";

afterEach(() => { mock.restore(); });

const controlLabels = new Proxy({}, { get: (_labels, name) => () => String(name) }) as ControlLabels;
const box = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message input" });

async function openChat() {
  const calls = answerRequests({});
  let preview!: (text: string) => void;
  let remount!: () => void;
  function Page() {
    const [version, setVersion] = useState(1);
    const [composerText, setComposerText] = useState<{ id: string; text: string } | null>(null);
    preview = (text) => setComposerText({ id: crypto.randomUUID(), text });
    remount = () => setVersion((current) => current + 1);
    return <ChatPanel kind="experiment" api="/api/experiments/5/chat" historyQueryKey={["chat", 5]} fetchHistory={async () => []} remountKey={String(version)} composerText={composerText} onComposerTextUsed={() => setComposerText(null)} />;
  }
  const router = createRouter({ routeTree: createRootRoute({ component: Page }), history: createMemoryHistory({ initialEntries: ["/"] }) });
  await router.load();
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, chatProvider: "openai-compatible", chatModel: "local", localEndpoint: "http://127.0.0.1:9/v1" });
  const { user } = renderWithQueries(<ControlLabelsProvider labels={controlLabels}><RouterProvider router={router as never} /></ControlLabelsProvider>, queryClient);
  await box();
  return {
    user,
    preview: (text: string) => act(() => preview(text)),
    remount: () => act(() => remount()),
    sent: () => calls.filter(({ method }) => method === "POST"),
  };
}

test("a handed-over text waits in the focused message box until the driver sends it", async () => {
  const { preview, sent } = await openChat();
  preview("Can you preview this change?");
  await waitFor(async () => expect((await box()).value).toBe("Can you preview this change?"));
  expect(document.activeElement).toBe(await box());
  expect(sent()).toEqual([]);
});

test("text already in the box stays, and the same request can be handed over again", async () => {
  const { user, preview, sent } = await openChat();
  await user.type(await box(), "The front washes out");
  preview("Preview the wing");
  await waitFor(async () => expect((await box()).value).toBe("The front washes out\nPreview the wing"));
  await user.clear(await box());
  preview("Preview the wing");
  await waitFor(async () => expect((await box()).value).toBe("Preview the wing"));
  expect(sent()).toEqual([]);
});

test("a chat that restarts does not fill the box with used text", async () => {
  const { preview, remount } = await openChat();
  preview("Preview the wing");
  await waitFor(async () => expect((await box()).value).toBe("Preview the wing"));
  const before = await box();
  remount();
  await waitFor(async () => expect(await box()).not.toBe(before));
  expect((await box()).value).toBe("");
});
