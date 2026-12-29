import { useQueryClient } from "@tanstack/react-query";
import type { UIMessage } from "ai";
import { type ComponentProps, useEffect, useState } from "react";
import { ChatPanel } from "@raceiq/assistant-ui/ui";

/**
 * TuneSetupChat — the setup-scoped chat inside an experiment (plan Phase D).
 *
 * Thin wrapper around the shared `ChatPanel` — keeps only what's specific to
 * this surface: the persisted-history fetch and the version-tree/test-list
 * cache invalidation on `onFinish` (a turn may have applied a change or
 * branched a version server-side inside apply_changes/branch_from_version).
 *
 * Personalisation: the conversation itself is the feel input. The Setup
 * Engineer is a tool-using agent (docs/architecture/setup-engineer.md) — it
 * calls `get_setup`/`get_symptoms`/`get_version_history` for context,
 * `preview_change` while discussing options, and `apply_changes` once the
 * driver confirms. "Generate setup from this chat" just sends a confirmation
 * message into the same conversation; the agent decides to call
 * `apply_changes` itself and the server posts the applied-tweaks summary back
 * into this thread, so no separate generate endpoint or reload plumbing is
 * needed — the streamed reply already contains the outcome.
 */
async function fetchTuneChatHistory(sessionId: number, gen?: number): Promise<UIMessage[]> {
  const url = gen === undefined ? `/api/experiments/${sessionId}/chat` : `/api/experiments/${sessionId}/chat?gen=${gen}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Chat history failed (${res.status})`);
  const data = (await res.json()) as { messages?: UIMessage[] };
  const msgs = (data.messages ?? []).filter((m) => m.role === "user" || m.role === "assistant");

  return msgs;
}

export function TuneSetupChat({
  sessionId,
  headVersionId,
  extendedContext,
  keyTerms,
  composerText,
  onComposerTextUsed,
}: {
  sessionId: number;
  headVersionId: number | null;
  /** Supplemental review detail; server branch evidence remains authoritative. */
  extendedContext?: string | null;
  keyTerms: (string | null | undefined)[];
} & Pick<ComponentProps<typeof ChatPanel>, "composerText" | "onComposerTextUsed">) {
  const queryClient = useQueryClient();
  const [running, setRunning] = useState(false);
  const [shownHead, setShownHead] = useState(headVersionId);

  // The new head arrives while the turn that made it is still streaming. A
  // remount seeds the chat from cached history, so it waits until the turn has
  // ended and its saved messages are loaded.
  useEffect(() => {
    if (running || headVersionId === shownHead) return;
    let current = true;
    void queryClient.invalidateQueries({ queryKey: ["experiment-chat-history", sessionId] }).then(() => {
      if (current) setShownHead(headVersionId);
    });
    return () => { current = false; };
  }, [headVersionId, queryClient, running, sessionId, shownHead]);

  return (
    <ChatPanel
      kind="experiment"
      keyTerms={keyTerms.filter((term): term is string => !!term)}
      api={`/api/experiments/${sessionId}/chat`}
      composerText={composerText}
      onComposerTextUsed={onComposerTextUsed}
      fetchHistory={(gen) => fetchTuneChatHistory(sessionId, gen)}
      historyQueryKey={["experiment-chat-history", sessionId]}
      remountKey={`${sessionId}:${shownHead ?? "none"}`}
      compactThreadId={`tune-session-${sessionId}`}
      extraBody={{ headVersionId, ...(extendedContext ? { extendedContext } : {}) }}
      onRunningChange={setRunning}
      onFinish={() => {
        queryClient.invalidateQueries({ queryKey: ["experiment-tests", sessionId] });
        queryClient.invalidateQueries({ queryKey: ["experiment", sessionId] });
        // Joins the fetch a new head waits for instead of cancelling it.
        queryClient.invalidateQueries({ queryKey: ["experiment-chat-history", sessionId] }, { cancelRefetch: false });
      }}
    />
  );
}
