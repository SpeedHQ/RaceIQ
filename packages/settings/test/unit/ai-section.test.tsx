import { act, answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { AiSection } from "../../ui/settings/AiSection";
import { renderSettings, savedSettings } from "../support/settings-page";

const MODEL = "gpt-5.4-mini";
const NO_MODELS = { gemini: [], openai: [], "openai-compatible": [], _errors: {} };
const PROVIDERS = [{ id: "gemini", name: "Gemini" }, { id: "openai", name: "OpenAI" }, { id: "openai-compatible", name: "OpenAI-compatible" }];
const realSetTimeout = globalThis.setTimeout;

beforeEach(() => {
  // Choices save after a pause of 500 ms; the tests do not wait for it.
  globalThis.setTimeout = Object.assign(
    (handler: () => void, delay?: number, ...args: unknown[]) => realSetTimeout(handler, delay === 500 ? 0 : delay, ...args),
    realSetTimeout,
  );
  for (const level of ["info", "warn", "error"] as const) spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  globalThis.setTimeout = realSetTimeout;
  mock.restore();
});

function renderAi(settings: Record<string, unknown>, models: Record<string, unknown> = NO_MODELS) {
  return renderSettings(<AiSection />, settings, (client) => {
    client.setQueryData(["ai-providers"], PROVIDERS);
    for (const providers of ["", "openai", "openai-compatible", "openai-compatible,openai"]) client.setQueryData(["ai-models", providers], models);
  });
}

const values = (name: string) => screen.queryAllByRole("combobox", { name }).map((picker) => (picker as HTMLInputElement).value);
const picker = (id: string) => document.getElementById(id) as HTMLInputElement;

test("OpenAI-compatible can be selected for every AI feature without a stored key", async () => {
  const saved = savedSettings({ openaiCompatibleApiKeySet: false });
  answerRequests({ ...saved.routes, "GET /api/ai-models": () => NO_MODELS });
  const { user } = renderAi(saved.settings);
  const features = { "ai-analysis-provider": "aiProvider", "ai-chat-provider": "chatProvider", "ai-auto-tune-provider": "autoTuneProvider", "ai-driver-profile-provider": "driverProfileProvider" };
  for (const id of Object.keys(features)) {
    await user.click(picker(id));
    expect(screen.getByRole("option", { name: "OpenAI" }).getAttribute("aria-disabled")).toBe("true");
    await user.click(screen.getByRole("option", { name: "OpenAI-compatible" }));
    expect(picker(id).value).toBe("OpenAI-compatible");
  }
  await waitFor(() => expect(Object.values(features).map((key) => saved.settings[key])).toEqual(Array(4).fill("openai-compatible")));
  expect(values("Thinking level").length + values("Reasoning level").length).toBe(0);
});

test("a missing OpenRouter key is named, and a failed key save is reported with the typed key kept", async () => {
  const saved = savedSettings({ localEndpoint: "https://openrouter.ai/api/v1", openaiCompatibleApiKeySet: false });
  answerRequests({ ...saved.routes, "PUT /api/ai-key": () => Response.json({ ok: false }, { status: 500 }) });
  const { user } = renderAi(saved.settings);
  await user.click(screen.getAllByRole("button", { name: "Edit" })[4]!);
  expect(screen.getAllByText("Add and save an API key to load available models.").length).toBeGreaterThan(0);
  const key = screen.getByLabelText("OpenAI-compatible API Key (optional)") as HTMLInputElement;
  await user.type(key, "gateway-secret");
  await user.tab();
  expect((await screen.findByRole("alert")).textContent).toContain("Failed to save API key");
  expect(key.value).toBe("gateway-secret");
});

test("a saved key is stored, no models is a normal state, and a failed refresh is announced and can be retried", async () => {
  const saved = savedSettings({ aiProvider: "openai-compatible", localEndpoint: "http://127.0.0.1:9/v1" });
  let modelsWork = false;
  const calls = answerRequests({
    ...saved.routes,
    "PUT /api/ai-key": () => {
      saved.settings.openaiCompatibleApiKeySet = true;
      return { ok: true };
    },
    "GET /api/ai-models": () => modelsWork ? NO_MODELS : Response.json({ error: "down" }, { status: 503 }),
  });
  const { user } = renderAi(saved.settings);
  await user.click(screen.getAllByRole("button", { name: "Edit" })[4]!);
  const key = screen.getByLabelText("OpenAI-compatible API Key (optional)") as HTMLInputElement;
  await user.type(key, "gateway-secret");
  await user.tab();
  expect(await screen.findByTitle("Clear stored key")).toBeDefined();
  expect(calls.find(({ path }) => path === "/api/ai-key")?.body).toEqual({ provider: "openai-compatible", apiKey: "gateway-secret" });
  expect(key.value).toBe("");

  const empty = screen.getByText("No models returned for this provider.");
  const refresh = within(empty.parentElement!).getByRole("button", { name: "Refresh" });
  await user.click(refresh);
  expect((await screen.findByRole("alert")).textContent).toContain("Failed to refresh models");
  modelsWork = true;
  await user.click(refresh);
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.getByText("No models returned for this provider.")).toBeDefined();
});

const openAiModels = { openai: [MODEL, "gpt-4.1-mini"].map((id) => ({ id, name: id })), _errors: {} };
const openAi = { openaiApiKeySet: true, aiProvider: "openai", aiModel: MODEL, chatProvider: "openai", chatModel: MODEL };

test("analysis and chat reasoning levels offer every level and are saved apart", async () => {
  const saved = savedSettings({ ...openAi, aiReasoningLevel: "medium", chatReasoningLevel: "medium" });
  const calls = answerRequests(saved.routes);
  const { user } = renderAi(saved.settings, openAiModels);
  const levels = () => [saved.settings.aiReasoningLevel, saved.settings.chatReasoningLevel];
  for (const id of ["ai-analysis-reasoning", "ai-chat-reasoning"]) {
    expect(picker(id).value).toBe("Medium ⭐");
    await user.click(picker(id));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["None", "Minimal", "Low", "Medium ⭐", "High", "XHigh", "Max"]);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
  }
  await user.click(picker("ai-analysis-reasoning"));
  await user.type(picker("ai-analysis-reasoning"), "None");
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["None"]);
  await user.keyboard("{ArrowDown}{Enter}");
  expect(picker("ai-analysis-reasoning").value).toBe("None");
  await waitFor(() => expect(levels()).toEqual(["none", "medium"]));

  await user.click(picker("ai-chat-reasoning"));
  await user.click(screen.getByRole("option", { name: "Max" }));
  await waitFor(() => expect(levels()).toEqual(["none", "max"]));
  const chatSave = calls.findLast(({ method }) => method === "PUT")?.body;
  expect(chatSave).toMatchObject({ chatReasoningLevel: "max" });
  expect(chatSave).not.toHaveProperty("aiReasoningLevel");
});

test("a failed reasoning save is named, and reopening shows the saved levels", async () => {
  const saved = savedSettings({ ...openAi, aiReasoningLevel: "high", chatReasoningLevel: "max" });
  answerRequests({ ...saved.routes, "PUT /api/settings": () => new Response("down", { status: 503, statusText: "Service Unavailable" }) });
  for (const [id, savedLabel] of [["ai-analysis-reasoning", "High"], ["ai-chat-reasoning", "Max"]] as const) {
    const { user, unmount } = renderAi(saved.settings, openAiModels);
    await user.click(picker(id));
    await user.click(screen.getByRole("option", { name: "Medium ⭐" }));
    expect(await screen.findByText("Service Unavailable")).toBeDefined();
    unmount();
    const reopened = renderAi(saved.settings, openAiModels);
    expect(picker(id).value).toBe(savedLabel);
    reopened.unmount();
  }
});

test("a refused save is not repeated until the driver changes something", async () => {
  const saved = savedSettings({ ...openAi, aiReasoningLevel: "high" });
  const calls = answerRequests({ ...saved.routes, "PUT /api/settings": () => new Response("down", { status: 503, statusText: "Service Unavailable" }) });
  const { user } = renderAi(saved.settings, openAiModels);
  const attempts = () => calls.filter(({ method }) => method === "PUT").map(({ body }) => body.aiReasoningLevel);
  const choose = async (level: string) => {
    await user.click(picker("ai-analysis-reasoning"));
    await user.click(screen.getByRole("option", { name: level }));
  };
  await choose("Low");
  expect(await screen.findByText("Service Unavailable")).toBeDefined();
  await act(async () => { await new Promise((resolve) => realSetTimeout(resolve, 50)); });
  expect(attempts()).toEqual(["low"]);
  await choose("Max");
  await waitFor(() => expect(attempts()).toEqual(["low", "max"]));
});

test("a choice made during a save is saved after it, not beside it", async () => {
  const saved = savedSettings({ ...openAi, aiReasoningLevel: "high" });
  let open = 0;
  let mostOpen = 0;
  const release: (() => void)[] = [];
  answerRequests({ ...saved.routes, "PUT /api/settings": async ({ body }: { body: Record<string, unknown> }) => {
    mostOpen = Math.max(mostOpen, ++open);
    await new Promise<void>((resolve) => { release.push(resolve); });
    open--;
    Object.assign(saved.settings, body);
    return { ok: true };
  } });
  const { user } = renderAi(saved.settings, openAiModels);
  for (const level of ["Low", "Max"]) {
    await user.click(picker("ai-analysis-reasoning"));
    await user.click(screen.getByRole("option", { name: level }));
    await act(async () => { await new Promise((resolve) => realSetTimeout(resolve, 20)); });
  }
  release.shift()!();
  await waitFor(() => expect(release).toHaveLength(1));
  release.shift()!();
  await waitFor(() => expect(saved.settings.aiReasoningLevel).toBe("max"));
  expect(mostOpen).toBe(1);
});

test("the reasoning level belongs to OpenAI only", async () => {
  answerRequests({});
  await act(async () => { renderAi({ ...openAi, aiProvider: "openai-compatible", chatReasoningLevel: "max" }, { ...openAiModels, "openai-compatible": [] }); });
  expect(picker("ai-analysis-reasoning")).toBeNull();
  expect(picker("ai-chat-reasoning").value).toBe("Max");
});
