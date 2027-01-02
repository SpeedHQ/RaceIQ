import { expect, test } from "bun:test";
import { endpointRequiresModel } from "../../../../integrations/ai/providers";

test.each([
  ["https://opencode.ai/zen/go/v1", true],
  ["http://192.168.1.20:1234/v1", true],
  ["https://localhost.example.com/v1", true],
  ["https://127.example.com/v1", true],
  ["http://localhost:1234/v1", false],
  ["localhost:1234/v1", false],
  ["http://127.0.0.1:1234/v1", false],
  ["http://[::1]:1234/v1", false],
  ["", false],
  [undefined, false],
])("an OpenAI-compatible server at %p needs a chosen model: %p", (endpoint, required) => {
  expect(endpointRequiresModel("openai-compatible", endpoint)).toBe(required);
});

test("the server address does not matter to other providers", () => {
  expect(endpointRequiresModel("gemini", "https://opencode.ai/zen/go/v1")).toBe(false);
});
