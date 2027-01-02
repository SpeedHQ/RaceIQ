import { answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { PaintShopAiSection } from "../../ui/settings/PaintShopModelSetting";
import { renderSettings, savedSettings } from "../support/settings-page";

afterEach(() => mock.restore());

const MODELS = { gemini: [], openai: [{ id: "gpt-5.4-mini", name: "GPT mini" }], "openai-compatible": [], _errors: {} };

test("Paint Shop gets its own model once one is chosen, and goes back to the AI Chat settings", async () => {
  const saved = savedSettings({ openaiApiKeySet: true });
  const calls = answerRequests({ ...saved.routes, "GET /api/ai-providers": [{ id: "openai", name: "OpenAI" }], "GET /api/ai-models": MODELS });
  const saves = () => calls.filter(({ method }) => method === "PUT").map(({ body }) => body);
  const { user } = renderSettings(<PaintShopAiSection />, saved.settings);
  const provider = () => screen.getByRole<HTMLInputElement>("combobox", { name: m.ai_provider_label() });
  expect(provider().value).toBe(m.race_engineer_use_chat_settings());

  await user.click(provider());
  await user.click(await screen.findByRole("option", { name: "OpenAI" }));
  expect(screen.getByText(m.race_engineer_model_required())).toBeDefined();
  expect(saves()).toEqual([]);

  await waitFor(() => expect(screen.queryByText(m.ai_loading_models())).toBeNull());
  await user.click(await screen.findByRole("combobox", { name: m.ai_model_label() }));
  await user.click(await screen.findByRole("option", { name: "GPT mini" }));
  await waitFor(() => expect(saves()).toEqual([{ paintShopProvider: "openai", paintShopModel: "gpt-5.4-mini" }]));

  await user.click(provider());
  await user.click(await screen.findByRole("option", { name: m.race_engineer_use_chat_settings() }));
  await waitFor(() => expect(saves()[1]).toEqual({ paintShopProvider: "", paintShopModel: "" }));
});
