import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

export interface Reply {
  text: string;
  thinkingMs?: number;
  chunkMs?: number;
}

interface ModelCall {
  body: string;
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

function chunk(delta: object, finishReason: string | null = null): string {
  return `data: ${JSON.stringify({ id: "chatcmpl-e2e", object: "chat.completion.chunk", created: 0, model: "local-model", choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
}

async function stream(response: ServerResponse, call: ModelCall, reply: Reply): Promise<void> {
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  response.flushHeaders();
  await delay(reply.thinkingMs ?? 0);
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

/** Deterministic OpenAI-compatible chat server: the `turn`-th chat request gets `replyFor(turn)`. */
export async function startFakeModel(replyFor: (turn: number) => Reply): Promise<FakeModel> {
  const calls: ModelCall[] = [];
  const server = createServer(async (request, response) => {
    const body = await readBody(request);
    if (!request.url?.endsWith("/chat/completions")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ object: "list", data: [{ id: "local-model", object: "model" }] }));
      return;
    }
    const parsed = JSON.parse(body) as { stream?: boolean; tools?: unknown[] };
    if (!parsed.stream || !parsed.tools?.length) {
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
    const call: ModelCall = { body, receivedAt: Date.now(), firstSentenceAt: null, finishedAt: null, cancelledAt: null };
    calls.push(call);
    response.on("close", () => {
      if (call.finishedAt === null) call.cancelledAt = Date.now();
    });
    await stream(response, call, replyFor(calls.length - 1));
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
