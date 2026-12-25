import { describe, expect, test } from "bun:test";
import { openAiCompatibleAuthHeaders } from "@raceiq/assistant/ai/openai-compatible-headers";
import { baseUrlFor } from "@raceiq/assistant/ai/provider-endpoints";

describe("OpenCode session header", () => {
  test("sends one stable session ID to OpenCode only", () => {
    const go = openAiCompatibleAuthHeaders("https://opencode.ai/inference/go/openai/v1", "key");
    expect(go.Authorization).toBe("Bearer key");
    expect(go["x-opencode-session"]).toMatch(/^ses_.+/);
    expect(openAiCompatibleAuthHeaders("https://opencode.ai/inference/go/openai/v1", "key")).toEqual(go);
    expect(openAiCompatibleAuthHeaders("https://opencode.ai.example.com/v1", "key")).toEqual({ Authorization: "Bearer key" });
    expect(openAiCompatibleAuthHeaders("http://localhost:1234/v1", "key")).toEqual({ Authorization: "Bearer key" });
  });
});

describe("baseUrlFor — fixed provider endpoints", () => {
  test("DeepSeek uses its official OpenAI-compatible endpoint", () => {
    expect(baseUrlFor("deepseek")).toBe("https://api.deepseek.com");
  });

  test("OpenAI uses its official endpoint", () => {
    expect(baseUrlFor("openai")).toBe("https://api.openai.com/v1");
  });

  test("OpenAI-compatible endpoints are user-configured", () => {
    expect(baseUrlFor("openai-compatible")).toBeUndefined();
  });

  test("Gemini does not use the OpenAI-compatible transport", () => {
    expect(baseUrlFor("gemini")).toBeUndefined();
  });
});
