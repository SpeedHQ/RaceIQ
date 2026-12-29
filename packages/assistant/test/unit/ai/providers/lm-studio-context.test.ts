import { describe, expect, spyOn, test } from "bun:test";
import { extractLmStudioContextLengths, parseLmStudioReasoning } from "@raceiq/assistant/ai/lm-studio-metadata";
import { getOpenAiCompatibleModelsDetailed, getOpenAiModelsDetailed } from "@raceiq/assistant/ai/providers";

describe("LM Studio context discovery", () => {
  test("uses loaded runtime context instead of model maximum", () => {
    const contexts = extractLmStudioContextLengths({
      models: [
        {
          key: "qwen/qwen3.5-9b",
          max_context_length: 262144,
          loaded_instances: [{ id: "qwen/qwen3.5-9b", config: { context_length: 8192 } }],
        },
      ],
    });

    expect(contexts.get("qwen/qwen3.5-9b")).toBe(8192);
  });

  test("authenticates model and context discovery when key is configured", async () => {
    const originalFetch = globalThis.fetch;
    const requests: RequestInit[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(init ?? {});
      const url = String(input);
      if (url.includes("/api/")) {
        return new Response(JSON.stringify({
          models: [{ key: "qwen", loaded_instances: [{ id: "qwen", config: { context_length: 8192 } }] }],
        }));
      }
      return new Response(JSON.stringify({ data: [{ id: "qwen" }] }));
    }) as typeof fetch;
    try {
      const result = await getOpenAiCompatibleModelsDetailed("http://local.test/v1", "gateway-secret");
      expect(result.models[0]?.contextLength).toBe(8192);
      expect(requests).toHaveLength(2);
      expect(requests.every((request) => new Headers(request.headers).get("authorization") === "Bearer gateway-secret")).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("omits authentication for anonymous discovery", async () => {
    const originalFetch = globalThis.fetch;
    const requests: RequestInit[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(init ?? {});
      return new Response(JSON.stringify({ data: [{ id: "qwen" }] }));
    }) as typeof fetch;
    try {
      await getOpenAiCompatibleModelsDetailed("http://local.test/v1");
      expect(requests.every((request) => !new Headers(request.headers).has("authorization"))).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("pins Unsloth Studio quants into chat model ids and skips non-chat models", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({
      data: [
        { id: "unsloth/Qwen3.5-9B-GGUF", quant: "UD-Q4_K_XL", task: "text-generation", loaded: true },
        { id: "unsloth/Qwen3.5-9B-GGUF:UD-Q2_K_XL", quant: "UD-Q2_K_XL", task: "text-generation" },
        { id: "unsloth/Qwen3.5-9B-GGUF", quant: "UD-Q4_K_XL", task: "text-generation" },
        { id: "unsloth/whisper-large-v3", task: "automatic-speech-recognition" },
        { id: "local-model" },
      ],
    })) as typeof fetch;
    try {
      const result = await getOpenAiCompatibleModelsDetailed("http://localhost:8888/v1");
      expect(result.models.map((model) => model.id)).toEqual([
        "unsloth/Qwen3.5-9B-GGUF:UD-Q4_K_XL",
        "unsloth/Qwen3.5-9B-GGUF:UD-Q2_K_XL",
        "local-model",
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("LM Studio thinking options", () => {
  const wire = { on: "wire-on", off: null };

  test.each([
    ["both options", { allowed_options: ["off", "on"], default: "on" }, { allowedOptions: ["on", "off"], default: "on", selectable: ["on"] }],
    ["options RaceIQ does not know", { allowed_options: ["low", "on", "turbo"], default: "turbo" }, { allowedOptions: ["on"], default: null, selectable: ["on"] }],
    ["a default that is not offered", { allowed_options: ["on"], default: "off" }, { allowedOptions: ["on"], default: null, selectable: ["on"] }],
    ["only unknown options", { allowed_options: ["low", "high"], default: "low" }, null],
    ["no options", { allowed_options: [], default: "on" }, null],
    ["options that are not a list", { allowed_options: "on", default: "on" }, null],
    ["no metadata", undefined, null],
    ["a plain flag", true, null],
  ])("reads %s", (_name, raw, expected) => {
    expect(parseLmStudioReasoning(raw, wire)).toEqual(expected as never);
  });

  test("ships with no option selectable until a live check has passed", () => {
    expect(parseLmStudioReasoning({ allowed_options: ["on", "off"], default: "on" })?.selectable).toEqual([]);
  });

  async function listModels(native: unknown, ids: string[]) {
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) =>
      String(input).includes("/api/") ? Response.json(native) : Response.json({ data: ids.map((id) => ({ id })) })) as typeof fetch);
    try {
      return (await getOpenAiCompatibleModelsDetailed("http://local.test/v1", undefined, wire)).models;
    } finally {
      fetchSpy.mockRestore();
    }
  }

  test("finds a model by key, loaded instance or variant, and the exact key wins", async () => {
    const native = {
      models: [
        { key: "qwen", variants: ["qwen@q4", "gemma"], loaded_instances: [{ id: "qwen:2" }], capabilities: { reasoning: { allowed_options: ["on"], default: "on" } } },
        { key: "gemma", capabilities: {} },
      ],
    };
    const models = await listModels(native, ["qwen", "qwen:2", "qwen@q4", "gemma", "unlisted"]);
    expect(models.map(({ reasoning }) => reasoning && reasoning.allowedOptions)).toEqual([["on"], ["on"], ["on"], null, null]);
  });

  test("a server that is not LM Studio gets no thinking property", async () => {
    const [model] = await listModels({ object: "list", data: [{ id: "qwen", object: "model" }] }, ["qwen"]);
    expect(model).not.toHaveProperty("reasoning");
  });
});

describe("OpenAI model discovery", () => {
  test("uses the configured key and lists only GPT-6 and newer text models", async () => {
    const originalFetch = globalThis.fetch;
    let requestedUrl = "";
    let authorization = "";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requestedUrl = String(input);
      authorization = new Headers(init?.headers).get("authorization") ?? "";
      return Response.json({
        data: [
          { id: "gpt-7" },
          { id: "gpt-6.1-mini-2026-11-01" },
          { id: "gpt-6" },
          { id: "gpt-5.9" },
          { id: "gpt-6o" },
          { id: "o4-mini" },
          { id: "gpt-6-audio-preview" },
          { id: "gpt-6-realtime" },
          { id: "gpt-6-mini-transcribe" },
          { id: "gpt-6-tts" },
          { id: "gpt-6-codex" },
          { id: "gpt-6-search-preview" },
          { id: "gpt-image-1" },
          { id: "text-embedding-3-large" },
          { id: 42 },
        ],
      });
    }) as typeof fetch;
    try {
      const result = await getOpenAiModelsDetailed("openai-secret");
      expect(requestedUrl).toBe("https://api.openai.com/v1/models");
      expect(authorization).toBe("Bearer openai-secret");
      expect(result.models).toEqual([
        { id: "gpt-6", name: "gpt-6" },
        { id: "gpt-6.1-mini-2026-11-01", name: "gpt-6.1-mini-2026-11-01" },
        { id: "gpt-7", name: "gpt-7" },
      ]);
      expect(result.error).toBeNull();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
