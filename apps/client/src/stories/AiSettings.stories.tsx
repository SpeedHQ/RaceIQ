import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { Settings } from "@raceiq/settings/ui";
import { SignedInPage } from "./fixtures/signed-in-page";

const PROVIDERS = [
  { id: "gemini", name: "Google Gemini" },
  { id: "openai", name: "OpenAI" },
  { id: "openai-compatible", name: "OpenAI-compatible" },
  { id: "chatgpt-subscription", name: "ChatGPT subscription", ready: true },
];
const NO_MODELS = { gemini: [], openai: [], "openai-compatible": [], _errors: {} };

function AiSettingsStory({ settings, models }: { settings: Record<string, unknown>; models: object }) {
  const createAnswers = () => {
    const saved: Record<string, unknown> = { ...DEFAULT_DISPLAY_SETTINGS, ...settings };
    return { "GET /api/settings": saved, "PUT /api/settings": { ok: true }, "PUT /api/ai-key": { ok: true }, "GET /api/ai-providers": PROVIDERS, "GET /api/ai-models": models };
  };
  return (
    <SignedInPage createAnswers={createAnswers}>
      <main className="h-screen bg-app-bg text-app-text"><Settings section="ai" /></main>
    </SignedInPage>
  );
}

const meta = {
  component: AiSettingsStory,
  parameters: { layout: "fullscreen" },
  args: { settings: {}, models: NO_MODELS },
} satisfies Meta<typeof AiSettingsStory>;

export default meta;
type Story = StoryObj<typeof meta>;

/** No provider has a key yet, so no model can be chosen. */
export const NoKeys: Story = {};

/** Chat uses a Gemini model that can think; analysis uses a Gemma model that cannot, so it has no thinking level. */
export const GeminiThinking: Story = {
  args: {
    settings: { geminiApiKeySet: true, aiProvider: "gemini", aiModel: "gemma-3-27b", chatProvider: "gemini", chatModel: "gemini-flash-latest", chatThinkingBudget: 1024 },
    models: { ...NO_MODELS, gemini: [{ id: "gemini-flash-latest", name: "Gemini Flash" }, { id: "gemma-3-27b", name: "Gemma 3" }] },
  },
};

/** The subscription offers a model for chat only. */
export const Subscription: Story = {
  args: {
    settings: { aiProvider: "chatgpt-subscription", chatProvider: "chatgpt-subscription", chatModel: "chat-only" },
    models: { ...NO_MODELS, "chatgpt-subscription": [{ id: "chat-only", name: "Chat only", features: ["chat"], supportsImages: false }] },
  },
};

/** Paint Shop has its own model; Race Engineer uses the AI Chat settings. */
export const PaintShopModel: Story = {
  args: {
    settings: { openaiApiKeySet: true, chatProvider: "openai", chatModel: "gpt-5.4-mini", paintShopProvider: "openai", paintShopModel: "gpt-5.4" },
    models: { ...NO_MODELS, openai: [{ id: "gpt-5.4-mini", name: "GPT-5.4 mini" }, { id: "gpt-5.4", name: "GPT-5.4" }] },
  },
};

export const ModelsUnavailable: Story = {
  args: {
    settings: { openaiApiKeySet: true, aiProvider: "openai", chatProvider: "openai" },
    models: { ...NO_MODELS, _errors: { openai: "Rate limited" } },
  },
};
