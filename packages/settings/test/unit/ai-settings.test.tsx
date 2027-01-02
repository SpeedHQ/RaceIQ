import { act, answerRequests, renderHook, testQueryClient, waitFor } from "@raceiq/test-dom";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { type ReactNode, StrictMode } from "react";
import { useAiSettings } from "../../ui/settings/useAiSettings";
import { savedSettings } from "../support/settings-page";

type AiSettings = ReturnType<typeof useAiSettings>;

const NO_MODELS = { gemini: [], openai: [], "openai-compatible": [], _errors: {} };
const SUBSCRIPTION = { id: "chatgpt-subscription", name: "ChatGPT", ready: true };
const realSetTimeout = globalThis.setTimeout;

beforeEach(() => {
  // A change saves itself after 500 ms; these tests save on request instead.
  globalThis.setTimeout = Object.assign(
    (handler: () => void, delay?: number, ...args: unknown[]) => realSetTimeout(delay === 500 ? () => {} : handler, delay, ...args),
    realSetTimeout,
  );
  for (const level of ["info", "warn", "error"] as const) spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  globalThis.setTimeout = realSetTimeout;
  mock.restore();
});

/** Opens the AI settings as the server has them. The server refuses keys while `keysWork` is false. */
async function openAiSettings(initial: Record<string, unknown>, { models = NO_MODELS as object, providers = [SUBSCRIPTION] as object[], keysWork = true, strict = false } = {}) {
  const saved = savedSettings(initial);
  const calls = answerRequests({
    ...saved.routes,
    "GET /api/ai-models": () => models,
    "PUT /api/ai-key": ({ body }) => {
      if (!keysWork) return Response.json({ ok: false }, { status: 500 });
      saved.settings[`${body.provider}ApiKeySet`] = body.apiKey !== "";
      return { ok: true };
    },
  });
  const queryClient = testQueryClient();
  queryClient.setQueryData(["ai-providers"], providers);
  const wrapper = ({ children }: { children: ReactNode }) => {
    const page = <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    return strict ? <StrictMode>{page}</StrictMode> : page;
  };
  const { result, unmount } = renderHook(() => useAiSettings(), { wrapper });
  const beforeLoading = result.current;
  await waitFor(() => expect(result.current.settingsLoaded).toBe(true));
  await act(async () => {});
  const sent = (path: string) => calls.filter((call) => call.method === "PUT" && call.path === path).map(({ body }) => body);
  return { result, unmount, queryClient, saved, calls, sent, beforeLoading };
}

const FEATURES: Record<string, { settings: object; state: (settings: AiSettings) => { apiKey: string; setApiKey: (key: string) => void; save: () => unknown; error: string | null } }> = {
  analysis: {
    settings: { aiProvider: "openai", aiModel: "analysis-model", aiThinkingBudget: null },
    state: ({ analysis }) => ({ apiKey: analysis.apiKey, setApiKey: analysis.setApiKey, save: analysis.handleSave, error: analysis.saveError }),
  },
  chat: {
    settings: { chatProvider: "openai", chatModel: "chat-model", chatThinkingBudget: null },
    state: ({ chat }) => ({ apiKey: chat.chatApiKey, setApiKey: chat.setChatApiKey, save: chat.handleChatSave, error: chat.chatSaveError }),
  },
  "auto tune": {
    settings: { autoTuneProvider: "openai", autoTuneModel: "tune-model" },
    state: ({ autoTune }) => ({ apiKey: autoTune.autoTuneApiKey, setApiKey: autoTune.setAutoTuneApiKey, save: autoTune.handleAutoTuneSave, error: autoTune.autoTuneSaveError }),
  },
  "driver profile": {
    settings: { driverProfileBackgroundEnabled: true, driverProfileProvider: "openai", driverProfileModel: "profile-model", driverProfileThinkingBudget: null, driverProfileMaxOutputTokens: 9000 },
    state: ({ driverProfile }) => ({ apiKey: driverProfile.driverProfileApiKey, setApiKey: driverProfile.setDriverProfileApiKey, save: driverProfile.handleDriverProfileSave, error: driverProfile.driverProfileSaveError }),
  },
};
const allFeatures = Object.assign({}, ...Object.values(FEATURES).map(({ settings }) => settings)) as Record<string, unknown>;

test.each(Object.keys(FEATURES))("%s saves its own settings together with a typed key", async (name) => {
  const { settings, state } = FEATURES[name]!;
  const { result, sent } = await openAiSettings(allFeatures);
  act(() => state(result.current).setApiKey("typed-key"));
  expect(state(result.current).apiKey).toBe("typed-key");
  expect(result.current.providerSetup.keyStatus.openai).toBe(false);
  await act(async () => { await state(result.current).save(); });
  expect(sent("/api/settings")).toEqual([settings]);
  expect(sent("/api/ai-key")).toEqual([{ provider: "openai", apiKey: "typed-key" }]);
  await waitFor(() => expect(result.current.providerSetup.keyStatus.openai).toBe(true));
  expect(state(result.current).apiKey).toBe("");
  expect(state(result.current).error).toBeNull();
});

test.each(Object.keys(FEATURES))("%s keeps a typed key that could not be saved and names the failure", async (name) => {
  const { state } = FEATURES[name]!;
  const { result } = await openAiSettings(allFeatures, { keysWork: false });
  act(() => state(result.current).setApiKey("typed-key"));
  await act(async () => { await state(result.current).save(); });
  await waitFor(() => expect(state(result.current).error).toBe("Failed to save API key"));
  expect(state(result.current).apiKey).toBe("typed-key");
  expect(result.current.providerSetup.keyStatus.openai).toBe(false);
  const failed = Object.entries(FEATURES).filter(([, feature]) => feature.state(result.current).error !== null);
  expect(failed.map(([failedName]) => failedName)).toEqual([name]);
});

test("opening the settings with a model that cannot think keeps the saved thinking budget", async () => {
  const { result } = await openAiSettings({ geminiApiKeySet: true, aiProvider: "gemini", aiModel: "gemma-3-27b", aiThinkingBudget: 2048 });
  expect(result.current.analysis.effectiveThinkingBudget).toBeNull();
  expect(result.current.analysis.canSaveAnalysis).toBe(false);
});

test("a key typed while another one is being saved is kept", async () => {
  const { result, sent } = await openAiSettings(allFeatures);
  act(() => result.current.analysis.setApiKey("first-key"));
  await act(async () => {
    const saving = result.current.analysis.handleSave();
    await Promise.resolve();
    result.current.analysis.setApiKey("second-key");
    await saving;
  });
  expect(result.current.analysis.apiKey).toBe("second-key");
  await act(async () => { await result.current.analysis.handleSave(); });
  expect(sent("/api/ai-key").map(({ apiKey }) => apiKey)).toEqual(["first-key", "second-key"]);
  expect(result.current.analysis.apiKey).toBe("");
});

test("a provider key typed while the previous one is being saved is kept", async () => {
  const { result } = await openAiSettings({});
  const { setKey, saveKey } = result.current.providerSetup;
  act(() => setKey("openai", "first-key"));
  await act(async () => {
    const saving = saveKey("openai", "first-key");
    setKey("openai", "second-key");
    await saving;
  });
  expect(result.current.providerSetup.keys.openai).toBe("second-key");
});

test("the thinking budget applies only to Gemini models that can think", async () => {
  const { result, sent } = await openAiSettings({
    geminiApiKeySet: true, aiProvider: "gemini", aiModel: "gemma-3-27b", aiThinkingBudget: 2048, chatProvider: "gemini", chatModel: "gemini-flash-latest", chatThinkingBudget: 1024,
    driverProfileProvider: "openai", driverProfileModel: "profile-model", driverProfileThinkingBudget: 512,
  });
  expect([result.current.analysis.modelSupportsThinking, result.current.analysis.effectiveThinkingBudget]).toEqual([false, null]);
  expect([result.current.chat.chatModelSupportsThinking, result.current.chat.effectiveChatThinkingBudget]).toEqual([true, 1024]);
  expect([result.current.driverProfile.driverProfileModelSupportsThinking, result.current.driverProfile.effectiveDriverProfileThinkingBudget]).toEqual([false, null]);
  act(() => {
    result.current.analysis.setModel("gemini-pro-latest");
    result.current.analysis.setThinkingBudget(4096);
  });
  await act(async () => { await result.current.analysis.handleSave(); });
  expect(sent("/api/settings")).toEqual([{ aiProvider: "gemini", aiModel: "gemini-pro-latest", aiThinkingBudget: 4096 }]);
});

const subscriptionSettings = {
  aiProvider: "chatgpt-subscription", chatProvider: "chatgpt-subscription",
  driverProfileBackgroundEnabled: true, driverProfileProvider: "chatgpt-subscription", driverProfileModel: "retired-model",
};
const subscriptionModels = { ...NO_MODELS, "chatgpt-subscription": [{ id: "chat-only", name: "Chat only", features: ["chat"], supportsImages: false }] };

test("a subscription model can be chosen only for the features it supports", async () => {
  const { result } = await openAiSettings(subscriptionSettings, { models: subscriptionModels });
  await waitFor(() => expect(result.current.chat.chatModels.map(({ id }) => id)).toEqual(["chat-only"]));
  expect(result.current.analysis.models).toEqual([]);
  expect([result.current.chat.canShowChatModelPicker, result.current.analysis.canShowModelPicker]).toEqual([true, false]);
  act(() => {
    result.current.chat.setChatModel("chat-only");
    result.current.analysis.setModel("chat-only");
  });
  expect([result.current.chat.canSaveChat, result.current.analysis.canSaveAnalysis]).toEqual([true, false]);
});

test("background driver profiles can be turned off after their subscription model is gone, but not moved to another missing model", async () => {
  const { result } = await openAiSettings(subscriptionSettings, { models: subscriptionModels });
  await waitFor(() => expect(result.current.driverProfile.driverProfileModel).toBe("retired-model"));
  expect(result.current.driverProfile.canSaveDriverProfile).toBe(false);
  act(() => result.current.driverProfile.setDriverProfileBackgroundEnabled(false));
  expect(result.current.driverProfile.canSaveDriverProfile).toBe(true);
  act(() => result.current.driverProfile.setDriverProfileModel("other-missing-model"));
  expect(result.current.driverProfile.canSaveDriverProfile).toBe(false);
});

test("subscription models stay hidden until the driver has signed in", async () => {
  const { result, calls } = await openAiSettings(subscriptionSettings, { models: subscriptionModels, providers: [{ ...SUBSCRIPTION, ready: false }] });
  await waitFor(() => expect(calls.some(({ path }) => path === "/api/ai-models")).toBe(true));
  await waitFor(() => expect(result.current.chat.aiModelsFetching).toBe(false));
  expect([result.current.chat.hasChatProviderKey, result.current.chat.chatModels]).toEqual([false, []]);
});

test("a provider that cannot list its models is named for its own feature", async () => {
  const models = { ...NO_MODELS, _errors: { openai: "Rate limited", "chatgpt-subscription": "session expired" } };
  const { result } = await openAiSettings({ openaiApiKeySet: true, aiProvider: "openai", chatProvider: "chatgpt-subscription" }, { models });
  await waitFor(() => expect(result.current.analysis.providerModelError).toBe("Rate limited"));
  expect(result.current.chat.chatProviderModelError).toBe("Failed to load models. Check API key and provider connection.");
  expect(result.current.autoTune.autoTuneProviderModelError).toBeNull();
});

test("saved choices appear once they load, and later reloads leave the driver's edits alone", async () => {
  const { result, queryClient, saved, beforeLoading } = await openAiSettings({ chatProvider: "openai", chatModel: "saved-model" });
  expect([beforeLoading.settingsLoaded, beforeLoading.chat.chatModel]).toEqual([false, ""]);
  await waitFor(() => expect(result.current.chat.chatModel).toBe("saved-model"));
  act(() => result.current.chat.setChatModel("edited-model"));
  saved.settings.chatModel = "changed-elsewhere";
  await act(async () => { await queryClient.invalidateQueries({ queryKey: queryKeys.settings }); });
  expect(queryClient.getQueryData<Record<string, unknown>>(queryKeys.settings)?.chatModel).toBe("changed-elsewhere");
  expect(result.current.chat.chatModel).toBe("edited-model");
});

test.each([false, true])("leaving the settings saves a choice that was still waiting, and only that (strict mode: %p)", async (strict) => {
  const initial = { chatProvider: "openai", chatModel: "saved-model" };
  const untouched = await openAiSettings(initial, { strict });
  untouched.unmount();
  await new Promise((resolve) => realSetTimeout(resolve, 0));
  expect(untouched.sent("/api/settings")).toEqual([]);

  const edited = await openAiSettings(initial, { strict });
  await waitFor(() => expect(edited.result.current.chat.chatModel).toBe("saved-model"));
  act(() => edited.result.current.chat.setChatModel("new-model"));
  expect(edited.sent("/api/settings")).toEqual([]);
  edited.unmount();
  await waitFor(() => expect(edited.saved.settings.chatModel).toBe("new-model"));
  await new Promise((resolve) => realSetTimeout(resolve, 0));
  expect(edited.sent("/api/settings")).toEqual([{ chatProvider: "openai", chatModel: "new-model", chatThinkingBudget: null }]);
});

test("a chat model chosen elsewhere replaces the shown one, and a later save keeps it", async () => {
  const { result, queryClient, saved, sent } = await openAiSettings({ chatProvider: "openai", chatModel: "saved-model" });
  await waitFor(() => expect(result.current.chat.chatModel).toBe("saved-model"));
  saved.settings.chatModel = "changed-elsewhere";
  await act(async () => { await queryClient.invalidateQueries({ queryKey: queryKeys.settings }); });
  await waitFor(() => expect(result.current.chat.chatModel).toBe("changed-elsewhere"));
  expect(result.current.chat.canSaveChat).toBe(false);
  act(() => result.current.chat.setChatReasoningLevel("high"));
  await act(async () => { await result.current.chat.handleChatSave(); });
  expect(sent("/api/settings")).toEqual([{ chatProvider: "openai", chatModel: "changed-elsewhere", chatThinkingBudget: null, chatReasoningLevel: "high" }]);
});

test("going back to the previous chat model while the new one is being saved is kept", async () => {
  const { result, queryClient } = await openAiSettings({ chatProvider: "openai", chatModel: "saved-model" });
  await waitFor(() => expect(result.current.chat.chatModel).toBe("saved-model"));
  act(() => result.current.chat.setChatModel("new-model"));
  await act(async () => {
    const saving = result.current.chat.handleChatSave();
    await Promise.resolve();
    result.current.chat.setChatModel("saved-model");
    await saving;
  });
  await waitFor(() => expect(queryClient.getQueryData<Record<string, unknown>>(queryKeys.settings)?.chatModel).toBe("new-model"));
  await act(async () => { await new Promise((resolve) => realSetTimeout(resolve, 0)); });
  expect(result.current.chat.chatModel).toBe("saved-model");
  expect(result.current.chat.canSaveChat).toBe(true);
});

test("a stored key is cleared for its provider", async () => {
  const { result, sent } = await openAiSettings({ openaiApiKeySet: true });
  expect(result.current.providerSetup.keyStatus.openai).toBe(true);
  await act(async () => { await result.current.analysis.clearKey("openai"); });
  expect(sent("/api/ai-key")).toEqual([{ provider: "openai", apiKey: "" }]);
  await waitFor(() => expect(result.current.providerSetup.keyStatus.openai).toBe(false));
  expect(result.current.analysis.saveError).toBeNull();
});

test("a key that could not be cleared is reported where the driver asked", async () => {
  const { result } = await openAiSettings({ openaiApiKeySet: true }, { keysWork: false });
  await act(async () => { await result.current.driverProfile.clearDriverProfileKey("openai"); });
  await waitFor(() => expect(result.current.driverProfile.driverProfileSaveError).toBe("Failed to save API key"));
  expect(result.current.analysis.saveError).toBeNull();
  expect(result.current.providerSetup.keyStatus.openai).toBe(true);
});

test("a new endpoint is saved and its models are loaded again", async () => {
  const { result, sent, calls } = await openAiSettings({ aiProvider: "openai-compatible" });
  const loads = () => calls.filter(({ path }) => path === "/api/ai-models").length;
  await waitFor(() => expect(loads()).toBe(1));
  await act(async () => { await result.current.providerSetup.saveEndpoint("http://127.0.0.1:9/v1"); });
  expect(sent("/api/settings")).toEqual([{ localEndpoint: "http://127.0.0.1:9/v1" }]);
  await waitFor(() => expect(loads()).toBe(2));
  expect(result.current.providerSetup.localEndpoint).toBe("http://127.0.0.1:9/v1");
});
