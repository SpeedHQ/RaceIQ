import { beforeEach, describe, expect, test } from "bun:test";
import {
  fetchWithResilience,
  providerCircuitSnapshot,
  resetProviderCircuits,
} from "@raceiq/assistant/ai/providers";
import { AiProviderError } from "@raceiq/assistant/ai/provider-error";
import { jsonResponse } from "../../../support/provider-response";

beforeEach(() => {
  resetProviderCircuits();
});

describe("fetchWithResilience — deadlines", () => {
  test("aborts a hung request with a typed timeout error", async () => {
    let sends = 0;
    const error = await fetchWithResilience({
      provider: "DeepSeek",
      modelId: "deepseek-flash",
      deadlines: { headersMs: 25, totalMs: 500 },
      retry: { maxAttempts: 3, baseDelayMs: 5 },
      deps: { sleep: async () => {} },
      send: () =>
        new Promise<Response>((_resolve, reject) => {
          sends += 1;
          // Resolved only by the abort; mirrors a socket that never answers.
          setTimeout(() => reject(new DOMException("aborted", "AbortError")), 1_000);
        }),
    }).catch((caught: unknown) => caught);

    expect(sends).toBe(3);
    expect(error).toBeInstanceOf(AiProviderError);
    expect((error as AiProviderError).code).toBe("timeout");
    expect((error as AiProviderError).message).toContain("did not start responding");
  });

  test("the total deadline covers the body, so a stalled body cannot hang the caller", async () => {
    const response = await fetchWithResilience({
      provider: "DeepSeek",
      deadlines: { headersMs: 500, totalMs: 40 },
      send: async () =>
        new Response(new ReadableStream<Uint8Array>({ start() {} }), {
          headers: { "content-type": "application/json" },
        }),
    });

    const error = await response.text().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AiProviderError);
    expect((error as AiProviderError).code).toBe("timeout");
  });
});

describe("fetchWithResilience — circuit breaker", () => {
  test("opens after the failure threshold, fails fast, then recovers through a half-open probe", async () => {
    const provider = "breaker-test";
    let healthy = false;
    let sends = 0;
    const run = () =>
      fetchWithResilience({
        provider,
        circuit: { failureThreshold: 2, cooldownMs: 40 },
        retry: { maxAttempts: 1 },
        send: async () => {
          sends += 1;
          if (!healthy) throw new TypeError("fetch failed");
          return jsonResponse({ ok: true });
        },
      });

    await expect(run()).rejects.toMatchObject({ code: "network" });
    await expect(run()).rejects.toMatchObject({ code: "network" });
    expect(providerCircuitSnapshot(provider).state).toBe("open");

    const sendsWhileOpen = sends;
    await expect(run()).rejects.toMatchObject({ code: "circuit-open" });
    expect(sends).toBe(sendsWhileOpen);

    await new Promise((resolve) => setTimeout(resolve, 60));
    healthy = true;
    const response = await run();
    expect(response.status).toBe(200);
    expect(providerCircuitSnapshot(provider).state).toBe("closed");
  });
});
