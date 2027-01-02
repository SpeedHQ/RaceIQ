import { answerRequests, controlLabels, renderWithQueries, screen, testQueryClient, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { ChatModelSwitcher } from "../../ui/ai-chat/ChatModelSwitcher";

afterEach(() => mock.restore());

const MODELS = { gemini: [], openai: [{ id: "small", name: "Small" }, { id: "large", name: "Large" }], "openai-compatible": [], _errors: {} };

function open(feature?: "paintShop", own: object = {}) {
  const settings = { ...DEFAULT_DISPLAY_SETTINGS, openaiApiKeySet: true, chatProvider: "openai", chatModel: "small", ...own };
  const calls = answerRequests({
    "GET /api/settings": () => ({ ...settings }),
    "PUT /api/settings": ({ body }: { body: object }) => {
      Object.assign(settings, body);
      return { ok: true };
    },
    "GET /api/ai-providers": [{ id: "openai", name: "OpenAI" }],
    "GET /api/ai-models": MODELS,
  });
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, { ...settings });
  queryClient.setQueryData(["ai-models", "openai"], MODELS);
  const { user } = renderWithQueries(<ControlLabelsProvider labels={controlLabels}><ChatModelSwitcher feature={feature} /></ControlLabelsProvider>, queryClient);
  const picker = () => screen.getByRole<HTMLInputElement>("combobox", { name: m.ai_model_label() });
  return {
    picker,
    saves: () => calls.filter(({ method }) => method === "PUT").map(({ body }) => body),
    choose: async (name: string) => {
      await user.click(picker());
      await user.click(await screen.findByRole("option", { name }));
    },
  };
}

test("the AI Chat picker saves only the AI Chat model", async () => {
  const { choose, saves } = open();
  await choose("Large");
  await waitFor(() => expect(saves()).toEqual([{ chatModel: "large", chatThinkingBudget: null }]));
});

test("the Paint Shop picker starts at the AI Chat model and saves only its own", async () => {
  const { picker, choose, saves } = open("paintShop");
  expect(picker().value).toBe("Small");
  await choose("Large");
  await waitFor(() => expect(saves()).toEqual([{ paintShopProvider: "openai", paintShopModel: "large" }]));
  await waitFor(() => expect(picker().value).toBe("Large"));
});

test("the Paint Shop picker goes back to the AI Chat settings", async () => {
  const { picker, choose, saves } = open("paintShop", { paintShopProvider: "openai", paintShopModel: "large" });
  expect(picker().value).toBe("Large");
  await choose(m.race_engineer_use_chat_settings());
  await waitFor(() => expect(saves()).toEqual([{ paintShopProvider: "", paintShopModel: "" }]));
  await waitFor(() => expect(picker().value).toBe("Small"));
});
