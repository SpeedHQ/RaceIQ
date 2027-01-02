import { expect, test } from "bun:test";
import { selectedAiSettings } from "@raceiq/assistant/ai/ai-runtime";
import { loadSettings, type AppSettings } from "@raceiq/runtime-config/settings";

const chat = { chatProvider: "gemini", chatModel: "chat-model", chatThinkingBudget: 256 } satisfies Partial<AppSettings>;

test("race engineer settings default to empty", () => {
  expect(loadSettings()).toMatchObject({ raceEngineerProvider: "", raceEngineerModel: "", raceEngineerTalkKey: "", raceEngineerWakeWord: false, raceEngineerVoice: null });
});

test("race engineer uses the chat provider and model when its provider is empty", () => {
  expect(selectedAiSettings({ ...loadSettings(), ...chat, aiProvider: "openai", aiModel: "analysis-model" }, "raceEngineer"))
    .toEqual({ provider: "gemini", model: "chat-model", thinkingBudget: 256 });
  expect(selectedAiSettings({ ...loadSettings(), ...chat, chatProvider: "chatgpt-subscription" }, "raceEngineer"))
    .toMatchObject({ provider: "chatgpt-subscription", model: "chat-model" });
});

test("race engineer uses its own provider and model when set", () => {
  expect(selectedAiSettings({ ...loadSettings(), ...chat, raceEngineerProvider: "anthropic", raceEngineerModel: "fast-model" }, "raceEngineer"))
    .toEqual({ provider: "anthropic", model: "fast-model", thinkingBudget: 256 });
});
