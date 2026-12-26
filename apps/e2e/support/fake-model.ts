import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

export interface ToolCall {
  name: string;
  args?: Record<string, unknown>;
}

export type Reply = { thinkingMs?: number } & (
  | { text: string; chunkMs?: number }
  | { toolCalls: readonly ToolCall[] }
  | { errorStatus: number }
);

interface ModelMessage {
  role: string;
  content?: unknown;
  tool_call_id?: string;
}

interface ModelRequest {
  model: string;
  stream?: boolean;
  messages: ModelMessage[];
  tools?: { function: { name: string } }[];
  max_tokens?: number;
  max_completion_tokens?: number;
}

export interface ModelCall {
  body: string;
  request: ModelRequest;
  receivedAt: number;
  firstSentenceAt: number | null;
  finishedAt: number | null;
  cancelledAt: number | null;
}

export interface FakeModel {
  url: string;
  calls: ModelCall[];
  close: () => Promise<void>;
}

async function readBody(request: IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of request) body += chunk;
  return body;
}

function messageText({ content }: ModelMessage): string {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.map((part: { text?: string }) => part.text ?? "").join("") : "";
}

/** What the app told the model before the conversation. */
export function systemPrompt({ request }: ModelCall): string {
  return request.messages.filter(({ role }) => role === "system").map(messageText).join("\n");
}

/** The question or message this request answers. */
export function lastUserText({ request }: ModelCall): string {
  const last = request.messages.findLast(({ role }) => role === "user");
  return last ? messageText(last) : "";
}

/** Results of the tools the app ran since the last user message, in call order. */
export function toolResults({ request }: ModelCall): unknown[] {
  const asked = request.messages.findLastIndex(({ role }) => role === "user");
  return request.messages.slice(asked + 1).filter(({ role }) => role === "tool").map((message) => JSON.parse(messageText(message)));
}

function chunk(delta: object, finishReason: string | null = null): string {
  return `data: ${JSON.stringify({ id: "chatcmpl-e2e", object: "chat.completion.chunk", created: 0, model: "local-model", choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
}

async function stream(response: ServerResponse, call: ModelCall, reply: Reply): Promise<void> {
  if ("errorStatus" in reply) {
    await delay(reply.thinkingMs ?? 0);
    response.writeHead(reply.errorStatus, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: "Scripted failure", type: "server_error" } }));
    call.finishedAt = Date.now();
    return;
  }
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  response.flushHeaders();
  await delay(reply.thinkingMs ?? 0);
  if ("toolCalls" in reply) {
    const calls = reply.toolCalls.map(({ name, args = {} }, index) => ({ index, id: `call-${call.receivedAt}-${index}`, type: "function", function: { name, arguments: JSON.stringify(args) } }));
    call.finishedAt = Date.now();
    response.end(`${chunk({ role: "assistant", tool_calls: calls })}${chunk({}, "tool_calls")}data: [DONE]\n\n`);
    return;
  }
  let sent = "";
  for (const word of reply.text.match(/\S+\s*|\n+/g) ?? []) {
    if (response.destroyed) return;
    response.write(chunk({ role: "assistant", content: word }));
    sent += word;
    // The voice client can only speak once a sentence has ended and the next one begins.
    if (call.firstSentenceAt === null && /[.!?]\s/.test(sent)) call.firstSentenceAt = Date.now();
    await delay(reply.chunkMs ?? 40);
  }
  call.firstSentenceAt ??= Date.now();
  call.finishedAt = Date.now();
  response.end(`${chunk({}, "stop")}data: [DONE]\n\n`);
}

/** Title requests have no tools. The last step of an answer has none either, but follows tool results. */
function isChatRequest({ stream: streams, tools, messages }: ModelRequest): boolean {
  return streams === true && (!!tools?.length || messages.some(({ role }) => role === "tool"));
}

/** Deterministic OpenAI-compatible chat server: the `turn`-th chat request gets `replyFor(turn, call)`. */
export async function startFakeModel(replyFor: (turn: number, call: ModelCall) => Reply): Promise<FakeModel> {
  const calls: ModelCall[] = [];
  const server = createServer(async (request, response) => {
    const body = await readBody(request);
    if (!request.url?.endsWith("/chat/completions")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ object: "list", data: [{ id: "local-model", object: "model" }] }));
      return;
    }
    const parsed = JSON.parse(body) as ModelRequest;
    if (!isChatRequest(parsed)) {
      const message = { role: "assistant", content: "Lap chat" };
      if (parsed.stream) {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(`${chunk(message)}${chunk({}, "stop")}data: [DONE]\n\n`);
      } else {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: "chatcmpl-e2e", object: "chat.completion", created: 0, model: "local-model", choices: [{ index: 0, message, finish_reason: "stop" }] }));
      }
      return;
    }
    const call: ModelCall = { body, request: parsed, receivedAt: Date.now(), firstSentenceAt: null, finishedAt: null, cancelledAt: null };
    calls.push(call);
    response.on("close", () => {
      if (call.finishedAt === null) call.cancelledAt = Date.now();
    });
    await stream(response, call, replyFor(calls.length - 1, call));
  });
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    calls,
    close: () => {
      const closed = Promise.withResolvers<void>();
      server.closeAllConnections();
      server.close(() => closed.resolve());
      return closed.promise;
    },
  };
}
