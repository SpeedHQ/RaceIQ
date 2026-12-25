import { expect, type APIRequestContext } from "@playwright/test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

interface StubSummary {
  headline: string;
  summary: string;
  advice: { faultId: string; action: string }[];
}

const SETTING_KEYS = ["driverProfileProvider", "driverProfileModel", "driverProfileBackgroundEnabled", "localEndpoint"] as const;

/**
 * Local OpenAI-compatible provider for the Driver Profiler. Points the seeded
 * server at it; always call `close()` in `finally` to restore the AI settings.
 */
export async function startDriverProfileAiStub(request: APIRequestContext) {
  let reply = "";
  const prompts: string[] = [];
  const server = createServer((incoming, response) => {
    let body = "";
    incoming.setEncoding("utf8");
    incoming.on("data", (chunk: string) => { body += chunk; });
    incoming.on("end", () => {
      prompts.push(body);
      const { stream } = JSON.parse(body || "{}") as { stream?: boolean };
      const base = { id: "stub", created: 0, model: "stub" };
      const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
      if (!stream) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ...base, object: "chat.completion", usage, choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }] }));
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (choice: object, extra: object = {}) => response.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [choice], ...extra })}\n\n`);
      chunk({ index: 0, delta: { role: "assistant", content: reply }, finish_reason: null });
      chunk({ index: 0, delta: {}, finish_reason: "stop" }, { usage });
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  const read = await request.get("/api/settings");
  expect(read.ok()).toBe(true);
  const settings = await read.json() as Record<string, unknown>;
  const original = Object.fromEntries(SETTING_KEYS.map((key) => [key, settings[key]]));
  const configured = await request.put("/api/settings", {
    data: {
      driverProfileProvider: "openai-compatible",
      driverProfileModel: "stub",
      driverProfileBackgroundEnabled: false,
      localEndpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    },
  });
  expect(configured.ok()).toBe(true);

  return {
    /** Raw request bodies the server sent, oldest first. */
    prompts,
    /** Every following run receives this answer. */
    respondWith(summary: StubSummary): void {
      reply = JSON.stringify(summary);
    },
    async close(): Promise<void> {
      try {
        const restored = await request.put("/api/settings", { data: original });
        expect(restored.ok()).toBe(true);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  };
}
