/**
 * NDJSON parser for the chat streaming protocol emitted by
 * `packages/backend-core/ai/chat-stream.ts`.
 *
 * Usage:
 *   const res = await fetch(...);
 *   await readChatStream(res, (event) => { ... });
 */

export type ChatStreamStatus = "starting" | "thinking" | "generating";
export type ChatUsage = { inputTokens: number; outputTokens: number; costUsd: number };
export type ChatStreamError = {
  type: "error";
  message: string;
  retryable?: boolean;
  statusCode?: number | null;
  provider?: string | null;
  modelId?: string | null;
  upstream?: { code?: number; message?: string; status?: string } | null;
};

export type ChatStreamEvent =
  | { type: "status"; state: ChatStreamStatus }
  | { type: "tool"; state: "start" | "end"; name: string }
  | { type: "text"; delta: string }
  | { type: "usage"; inputTokens: number; outputTokens: number; costUsd?: number; durationMs?: number; model?: string; toolCalls?: number }
  | { type: "ping" }
  | ChatStreamError
  | { type: "done" }
  // Open-ended tail so analyse-specific events ("meta", "result") and any
  // future additions flow through without needing to widen the union here.
  | { type: string; [key: string]: unknown };

export async function readChatStream(res: Response, onEvent: (event: ChatStreamEvent) => void): Promise<void> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error("No response body");
  const decoder = new TextDecoder();
  let buf = "";
  // Stream the body, split on \n, parse each complete line as a JSON event.
  // Partial lines buffer until the next read resolves them.
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx = buf.indexOf("\n");
    while (idx >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) {
        idx = buf.indexOf("\n");
        continue;
      }
      // Parse and dispatch are separated: only JSON.parse is guarded here.
      // onEvent runs OUTSIDE the try so an error the callback throws (e.g. on a
      // {type:"error"} stream event) propagates to the caller instead of being
      // mistaken for a malformed line and swallowed.
      let event: ChatStreamEvent | undefined;
      try {
        event = JSON.parse(line) as ChatStreamEvent;
      } catch {
        console.warn("[ChatStream] malformed NDJSON line", line.slice(0, 200));
      }
      if (event) onEvent(event);
      idx = buf.indexOf("\n");
    }
  }
  // Flush any trailing line (no \n) — rare, usually the `done` already fired.
  const tail = buf.trim();
  if (tail) {
    let event: ChatStreamEvent | undefined;
    try {
      event = JSON.parse(tail) as ChatStreamEvent;
    } catch {
      console.warn("[ChatStream] malformed NDJSON tail", tail.slice(0, 200));
    }
    if (event) onEvent(event);
  }
}
