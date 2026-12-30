import { act, answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, beforeAll, expect, mock, test } from "bun:test";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { TestReviewPage } from "../../ui/tunes/review/TestReviewPage";
import { experiment, version } from "../support/experiment-start";
import { openPage } from "../support/setups-page";

beforeAll(() => initGameAdapters());
afterEach(() => mock.restore());

const lap = (id: number, experimentVersionId: number) => ({
  id, sessionId: 7, lapNumber: id, lapTime: 90 + id, isValid: true, classification: null, createdAt: "2026-01-01T00:00:00Z", carId: "f1", trackId: "indy",
  experimentId: 5, experimentVersionId, experimentOuting: 1, processing: { state: "ready", stage: null, error: null },
}) as LapMeta;

test("the review chat uses the experiment thread and knows the open version is not the active one", async () => {
  const calls = answerRequests({
    "GET /api/experiments/5": experiment({ headVersionId: 32 }),
    "GET /api/experiments/5/versions": [version({ label: "Base setup" }), version({ id: 32, version: 2, label: "Softer rear ARB", parentVersionId: 31 })],
    "GET /api/laps": [lap(1, 31), lap(2, 31), lap(3, 32)],
    "GET /api/experiments/5/chat": { messages: [] },
    "GET /api/chats/tune-session-5/generations": { activeThreadId: "tune-session-5", generations: [{ threadId: "tune-session-5", generation: 1, active: true }] },
    "POST /api/experiments/5/chat": () => new Response("", { headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } }),
  });
  const { user, queryClient } = await openPage(() => <TestReviewPage gameId="ac-evo" experimentId={5} versionId={31} />);
  act(() => { queryClient.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, chatProvider: "openai-compatible", chatModel: "local", localEndpoint: "http://127.0.0.1:9/v1" }); });

  await user.click(await screen.findByRole("button", { name: "AI chat" }));
  expect(await screen.findByText("You are looking at Base setup. The engineer changes the active version, Softer rear ARB.")).toBeDefined();
  await user.type(await screen.findByRole("textbox", { name: "Message input" }), "What next?{Enter}");
  await waitFor(() => expect(calls.some(({ method, path }) => method === "POST" && path.endsWith("/chat"))).toBe(true));
  const sent = calls.filter(({ method, path }) => method === "POST" && path.endsWith("/chat"));
  expect(sent.map(({ path }) => path)).toEqual(["/api/experiments/5/chat"]);
  expect(sent[0]!.body.headVersionId).toBe(32);
  expect(sent[0]!.body.extendedContext).toContain("Open version: v1 (Base setup). This is NOT the active version. The active version is v2 (Softer rear ARB)");
});
