import { describe, test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { isRadioEnabledForAnyGame, radioCalloutsForGame } from "@raceiq/shared/racing/radio-callouts";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import { getFlagCalloutMode, getStationaryCalloutsEnabled, loadSettings, saveSettings, PartialSettingsSchema } from "@raceiq/runtime-config/settings";
import { createSettingsRoutes } from "../../server";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { getRecordingFrequencyHz, setRecordingFrequencyHz } from "@raceiq/game-sdk/runtime/config/recording-frequency";
import { RECORDING_FREQUENCIES_HZ } from "@raceiq/shared/platform/runtime/recording-frequency";
import { disableLaunchOnLogin, enableLaunchOnLogin, isLaunchOnLoginEnabled, isLaunchOnLoginSupported } from "@raceiq/runtime-config/platform/launch-on-login";

const udpListener = {
  receiving: false,
  packetsPerSec: 0,
  droppedPackets: 0,
  port: 5301,
  async restart(port: number) { this.port = port; },
};
const settingsRoutes = createSettingsRoutes({
  udpListener,
  chatGptAccounts: null,
  isTrustedLocalRequest: () => true,
  hasDirectLocalAiAccess: () => true,
  checkAutomaticLiveEngineerVoicePackUpdate: async () => undefined,
});

// Follows DATA_DIR so this never mutates the real dev settings.json —
// `bun run test` isolates DATA_DIR to a throwaway directory (see package.json).
const SETTINGS_DIR = process.env.DATA_DIR ?? "./data";
const SETTINGS_PATH = `${SETTINGS_DIR}/settings.json`;

describe("pocketTtsPath changes", () => {
  const untrusted = createSettingsRoutes({
    udpListener,
    chatGptAccounts: null,
    isTrustedLocalRequest: () => false,
    hasDirectLocalAiAccess: () => true,
    checkAutomaticLiveEngineerVoicePackUpdate: async () => undefined,
  });
  let originalContent: string | null;
  beforeEach(() => {
    mkdirSync(SETTINGS_DIR, { recursive: true });
    originalContent = existsSync(SETTINGS_PATH) ? readFileSync(SETTINGS_PATH, "utf-8") : null;
    writeFileSync(SETTINGS_PATH, JSON.stringify({ udpPort: udpListener.port, pocketTtsPath: "pocket-tts" }));
  });
  afterEach(() => {
    rmSync(`${SETTINGS_PATH}.tmp`, { force: true });
    if (originalContent === null) rmSync(SETTINGS_PATH, { force: true });
    else writeFileSync(SETTINGS_PATH, originalContent);
  });
  const put = (routes: typeof settingsRoutes, body: object) => routes.request("/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  test("untrusted requests cannot change the path but may resend the current value", async () => {
    expect((await put(untrusted, { pocketTtsPath: "\\\\evil\\share\\tts.exe" })).status).toBe(403);
    expect(loadSettings().pocketTtsPath).toBe("pocket-tts");
    expect((await put(untrusted, { pocketTtsPath: "pocket-tts" })).status).toBe(200);
  });

  test("trusted requests can change the path", async () => {
    expect((await put(settingsRoutes, { pocketTtsPath: "C:\\tools\\pocket-tts.exe" })).status).toBe(200);
    expect(loadSettings().pocketTtsPath).toBe("C:\\tools\\pocket-tts.exe");
  });
});

describe("desktop startup ownership", () => {
  let originalContent: string | null;
  let originalDesktop: string | undefined;
  let originalE2e: string | undefined;

  beforeEach(() => {
    mkdirSync(SETTINGS_DIR, { recursive: true });
    originalContent = existsSync(SETTINGS_PATH) ? readFileSync(SETTINGS_PATH, "utf-8") : null;
    originalDesktop = process.env.RACEIQ_DESKTOP;
    originalE2e = process.env.RACEIQ_E2E;
    process.env.RACEIQ_DESKTOP = "1";
    process.env.RACEIQ_E2E = "1";
  });

  afterEach(() => {
    if (originalDesktop === undefined) delete process.env.RACEIQ_DESKTOP;
    else process.env.RACEIQ_DESKTOP = originalDesktop;
    if (originalE2e === undefined) delete process.env.RACEIQ_E2E;
    else process.env.RACEIQ_E2E = originalE2e;
    rmSync(`${SETTINGS_PATH}.tmp`, { force: true });
    if (originalContent === null) rmSync(SETTINGS_PATH, { force: true });
    else writeFileSync(SETTINGS_PATH, originalContent);
  });

  test("migrates a legacy liveEngineerVoiceId to the English voice selection", () => {
    writeFileSync(SETTINGS_PATH, JSON.stringify({ liveEngineerVoiceId: "custom-me-abc123" }));
    const migrated = loadSettings() as unknown as Record<string, unknown>;
    expect(migrated.liveEngineerVoiceIds).toEqual({ en: "custom-me-abc123" });
    expect(migrated).not.toHaveProperty("liveEngineerVoiceId");
    writeFileSync(SETTINGS_PATH, JSON.stringify({ liveEngineerVoiceId: "", liveEngineerVoiceIds: { de: "de-lena" } }));
    expect(loadSettings().liveEngineerVoiceIds).toEqual({ de: "de-lena" });
  });

  test("keeps flag callouts per game and calls every flag by default", () => {
    writeFileSync(SETTINGS_PATH, JSON.stringify({}));
    loadSettings();
    expect([getFlagCalloutMode("lmu"), getFlagCalloutMode("acc")]).toEqual(["all", "all"]);
    writeFileSync(SETTINGS_PATH, JSON.stringify({ radioFlagCallouts: { lmu: "current", acc: "off" } }));
    loadSettings();
    expect([getFlagCalloutMode("lmu"), getFlagCalloutMode("acc"), getFlagCalloutMode("iracing")]).toEqual(["current", "off", "all"]);
  });

  test("keeps radio callouts per game and inherits the app-wide choice elsewhere", () => {
    writeFileSync(SETTINGS_PATH, JSON.stringify({
      radioSpotterEnabled: true,
      radioRaceEngineerEnabled: false,
      radioGameCallouts: { lmu: { spotter: false, raceEngineer: true }, "ac-evo": { stationaryCallouts: false } },
    }));
    const settings = loadSettings();
    expect(radioCalloutsForGame(settings, "lmu")).toEqual({ spotter: false, raceEngineer: true, stationaryCallouts: true });
    expect(radioCalloutsForGame(settings, "acc")).toEqual({ spotter: true, raceEngineer: false, stationaryCallouts: true });
    expect([getStationaryCalloutsEnabled("ac-evo"), getStationaryCalloutsEnabled("lmu")]).toEqual([false, true]);
    expect(isRadioEnabledForAnyGame({ ...settings, radioSpotterEnabled: false }, "raceEngineer")).toBe(true);
    expect(isRadioEnabledForAnyGame({ ...settings, radioSpotterEnabled: false, radioGameCallouts: {} })).toBe(false);
    expect(isRadioEnabledForAnyGame({ ...settings, radioSpotterEnabled: false, radioGameCallouts: { "fm-2023": { spotter: true } } })).toBe(false);
  });

  test("reconciles a legacy preference without consulting or changing OS startup", () => {
    writeFileSync(SETTINGS_PATH, JSON.stringify({ launchOnLogin: true, driverName: "Existing driver" }));
    expect(isLaunchOnLoginSupported()).toBe(false);
    expect(isLaunchOnLoginEnabled()).toBe(false);
    enableLaunchOnLogin("unused");
    disableLaunchOnLogin();
    const settings = loadSettings({ syncLaunchOnLogin: false });
    expect(settings.launchOnLogin).toBe(false);
    expect(settings.driverName).toBe("Existing driver");
    expect(JSON.parse(readFileSync(SETTINGS_PATH, "utf-8")).launchOnLogin).toBe(false);
    saveSettings({ ...settings, launchOnLogin: true });
    expect(JSON.parse(readFileSync(SETTINGS_PATH, "utf-8")).launchOnLogin).toBe(false);
  });

  test("exposes capability and rejects spoofed enable while allowing onboarding saves", async () => {
    writeFileSync(SETTINGS_PATH, JSON.stringify({ launchOnLogin: true, udpPort: udpListener.port }));
    const response = await settingsRoutes.request("/api/settings");
    const settings = await response.json();
    expect(settings.launchOnLoginSupported).toBe(false);
    expect(settings.launchOnLoginOwner).toBe("desktop");
    expect(settings.launchOnLogin).toBe(false);

    const enable = await settingsRoutes.request("/api/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ launchOnLogin: true, launchOnLoginSupported: true, launchOnLoginOwner: "server" }),
    });
    expect(enable.status).toBe(409);
    expect((await enable.json()).code).toBe("LAUNCH_ON_LOGIN_UNSUPPORTED");
    const onboarding = await settingsRoutes.request("/api/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ launchOnLogin: false, onboardingComplete: true }),
    });
    expect(onboarding.status).toBe(200);
    expect(loadSettings().launchOnLogin).toBe(false);
  });

  test("migrates legacy OpenAI reasoning and persists explicit levels independently", async () => {
    writeFileSync(SETTINGS_PATH, JSON.stringify({ udpPort: udpListener.port, aiReasoningEnabled: false, chatReasoningEnabled: true }));
    const getSettings = async () => (await settingsRoutes.request("/api/settings")).json();
    const putSettings = (body: object) => settingsRoutes.request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    expect(await getSettings()).toMatchObject({ aiReasoningLevel: "none", chatReasoningLevel: "medium" });
    expect((await putSettings({ aiReasoningLevel: "high" })).status).toBe(200);
    expect(await getSettings()).toMatchObject({ aiReasoningLevel: "high", chatReasoningLevel: "medium" });
    expect((await putSettings({ chatReasoningLevel: "minimal" })).status).toBe(200);
    expect((await putSettings({ aiReasoningLevel: "low", chatReasoningLevel: "invalid" })).status).toBe(400);
    expect(await getSettings()).toMatchObject({ aiReasoningLevel: "high", chatReasoningLevel: "minimal" });
  });

  test("preserves standalone behavior on platforms without backend startup support", async () => {
    delete process.env.RACEIQ_DESKTOP;
    // Never touch a real Windows startup registration if run from a compiled binary.
    if (isLaunchOnLoginSupported()) return;

    writeFileSync(SETTINGS_PATH, JSON.stringify({ udpPort: udpListener.port }));
    saveSettings({ ...loadSettings({ syncLaunchOnLogin: false }), launchOnLogin: true });
    expect(loadSettings({ syncLaunchOnLogin: false }).launchOnLogin).toBe(true);
    const getResponse = await settingsRoutes.request("/api/settings");
    expect((await getResponse.json()).launchOnLoginOwner).toBe("server");

    const response = await settingsRoutes.request("/api/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ launchOnLogin: true }),
    });
    expect(response.status).toBe(200);
    expect(loadSettings({ syncLaunchOnLogin: false }).launchOnLogin).toBe(true);
  });

  test("hides keep-running without the desktop host and rejects setting it", async () => {
    delete process.env.RACEIQ_DESKTOP;
    writeFileSync(SETTINGS_PATH, JSON.stringify({ udpPort: udpListener.port }));

    expect(await (await settingsRoutes.request("/api/settings")).json()).not.toHaveProperty("keepRunningWhenClosed");
    const response = await settingsRoutes.request("/api/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keepRunningWhenClosed: true }),
    });
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("KEEP_RUNNING_UNSUPPORTED");
    expect(JSON.parse(readFileSync(SETTINGS_PATH, "utf-8"))).not.toHaveProperty("keepRunningWhenClosed");
  });
});

describe("callout language greeting", () => {
  let originalContent: string | null;

  beforeEach(() => {
    mkdirSync(SETTINGS_DIR, { recursive: true });
    originalContent = existsSync(SETTINGS_PATH) ? readFileSync(SETTINGS_PATH, "utf-8") : null;
  });

  afterEach(() => {
    rmSync(`${SETTINGS_PATH}.tmp`, { force: true });
    if (originalContent === null) rmSync(SETTINGS_PATH, { force: true });
    else writeFileSync(SETTINGS_PATH, originalContent);
  });

  async function put(patch: Record<string, unknown>): Promise<unknown[]> {
    const broadcast = spyOn(wsManager, "broadcastNotification").mockImplementation(() => {});
    try {
      const response = await settingsRoutes.request("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
      expect(response.status).toBe(200);
      return broadcast.mock.calls.map(([message]) => message).filter((message) => (message as { type: string }).type === "live-engineer-radio-greeting");
    } finally {
      broadcast.mockRestore();
    }
  }

  test("greets in the new language only when the effective callout language changes", async () => {
    writeFileSync(SETTINGS_PATH, JSON.stringify({ udpPort: udpListener.port, language: "en" }));
    expect(loadSettings().liveEngineerCalloutLanguage).toBe("default");
    expect(await put({ language: "pt-BR" })).toEqual([{ type: "live-engineer-radio-greeting", language: "pt" }]);
    expect(await put({ language: "ja" })).toEqual([{ type: "live-engineer-radio-greeting", language: "en" }]);
    expect(await put({ language: "ko" })).toEqual([]);
    expect(await put({ liveEngineerCalloutLanguage: "de" })).toEqual([{ type: "live-engineer-radio-greeting", language: "de" }]);
    expect(await put({ language: "fr" })).toEqual([]);
    expect(await put({ liveEngineerCalloutLanguage: "default" })).toEqual([{ type: "live-engineer-radio-greeting", language: "fr" }]);
  });
});

describe("credential request validation", () => {
  test("rejects unsupported providers and malformed keys before accessing the OS store", async () => {
    for (const body of [
      { provider: 'gemini"; printf unexpected', apiKey: "test" },
      { provider: "../other-account", apiKey: "test" },
      { provider: "gemini", apiKey: 123 },
      { provider: "gemini", apiKey: null },
      { provider: "gemini" },
      { provider: "gemini", apiKey: "test\0key" },
      { provider: "gemini", apiKey: "x".repeat(8193) },
    ]) {
      const response = await settingsRoutes.request("/api/ai-key", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
    }
  });
});

describe("settings with unit system", () => {
  let originalContent: string | null = null;

  beforeEach(() => {
    if (existsSync(SETTINGS_PATH)) {
      originalContent = readFileSync(SETTINGS_PATH, "utf-8");
    }
  });

  afterEach(() => {
    if (originalContent) {
      writeFileSync(SETTINGS_PATH, originalContent);
    }
  });

  test("persists and clears the HUD hostname without changing other settings", () => {
    const before = loadSettings();
    saveSettings({...before, hudHostname: " Race-PC.Example.ts.net "});
    expect(loadSettings().hudHostname).toBe("race-pc.example.ts.net");
    expect(loadSettings().udpPort).toBe(before.udpPort);
    saveSettings({...loadSettings(), hudHostname: ""});
    expect(loadSettings().hudHostname).toBe("");
    expect(PartialSettingsSchema.safeParse({hudHostname: "http://pc.ts.net"}).success).toBe(false);
  });

  test("saves one panel layout per workspace and rejects malformed layouts", async () => {
    const put = (key: string, body: unknown) => settingsRoutes.request(`/api/settings/panel-layouts/${key}`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const spectate = { widths: { "spectate-telemetry-panel": 420 }, railWidth: 640, order: ["spectate-data-panel"], stacks: [["spectate-telemetry-panel", "spectate-data-panel"]], heights: { "spectate-telemetry-panel": 1.4, "spectate-data-panel": 0.6 } };
    expect((await put("spectate-panel-width", spectate)).status).toBe(200);
    expect((await put("replay-panel-width", { widths: {}, railWidth: null })).status).toBe(200);
    const settings = await (await settingsRoutes.request("/api/settings")).json() as { panelLayouts: Record<string, unknown> };
    expect(settings.panelLayouts["spectate-panel-width"]).toEqual(spectate);
    expect(settings.panelLayouts["replay-panel-width"]).toEqual({ widths: {}, railWidth: null });
    expect((await put("spectate-panel-width", { widths: { a: -1 }, railWidth: null })).status).toBe(400);
    expect((await put("Bad Key", { widths: {}, railWidth: null })).status).toBe(400);
    expect(loadSettings().panelLayouts["spectate-panel-width"]).toEqual(spectate);
  });

  test("dock pages and preset round-trip, cap at 20 pages, and legacy layouts gain no fields", async () => {
    const put = (body: unknown) => settingsRoutes.request("/api/settings/panel-layouts/spectate-panel-width", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const read = async () => (await (await settingsRoutes.request("/api/settings")).json() as { panelLayouts: Record<string, unknown> }).panelLayouts["spectate-panel-width"];
    const page = (preset?: string, docked?: string[]) => ({ widths: {}, railWidth: null, ...(preset ? { preset } : {}), ...(docked ? { docked } : {}) });
    const paged = { widths: {}, railWidth: null, pages: [page("corners", ["spectate-analytics-braking"]), page(undefined, [])], activePage: 1 };
    expect((await put(paged)).status).toBe(200);
    expect(await read()).toEqual(paged);
    expect(loadSettings().panelLayouts["spectate-panel-width"]).toEqual(paged);

    const nineteen = { ...paged, pages: Array.from({ length: 19 }, (_, index) => page(undefined, [`p${index}`])) };
    expect((await put(nineteen)).status).toBe(200);
    expect(await read()).toEqual(nineteen);

    const tooMany = { ...paged, pages: Array.from({ length: 25 }, (_, index) => page(undefined, [`p${index}`])) };
    expect((await put(tooMany)).status).toBe(200);
    expect((await read() as { pages: unknown[] }).pages).toEqual(tooMany.pages.slice(0, 19));

    const legacy = { widths: { "spectate-telemetry-panel": 420 }, railWidth: null };
    expect((await put(legacy)).status).toBe(200);
    expect(await read()).toEqual(legacy);
  });

  test("a malformed stored panel layout resets layouts without resetting other settings", () => {
    if (!existsSync(SETTINGS_DIR)) mkdirSync(SETTINGS_DIR, { recursive: true });
    writeFileSync(SETTINGS_PATH, JSON.stringify({ udpPort: 5300, panelLayouts: { "spectate-panel-width": { widths: "wide" } } }));
    const settings = loadSettings();
    expect(settings.udpPort).toBe(5300);
    expect(settings.panelLayouts).toEqual({});
  });

  test("loadSettings returns defaults when file has only udpPort (migration)", () => {
    if (!existsSync(SETTINGS_DIR)) mkdirSync(SETTINGS_DIR, { recursive: true });
    writeFileSync(SETTINGS_PATH, JSON.stringify({ udpPort: 5300 }));
    const settings = loadSettings();
    expect(settings.unit).toBe("metric");
  });

  test("loadSettings migrates legacy speedUnit to unit", () => {
    if (!existsSync(SETTINGS_DIR)) mkdirSync(SETTINGS_DIR, { recursive: true });
    writeFileSync(SETTINGS_PATH, JSON.stringify({ udpPort: 5300, speedUnit: "mph" }));
    const settings = loadSettings();
    expect(settings.unit).toBe("imperial");
  });

  test("loadSettings strips legacy threshold fields", () => {
    if (!existsSync(SETTINGS_DIR)) mkdirSync(SETTINGS_DIR, { recursive: true });
    writeFileSync(SETTINGS_PATH, JSON.stringify({
      udpPort: 5300,
      tireTempCelsiusThresholds: { cold: 60, warm: 100, hot: 130 },
      tireHealthThresholds: { values: [20, 40, 60, 80] },
      suspensionThresholds: { values: [25, 65, 85] },
    }));
    const loaded = loadSettings() as Record<string, unknown>;
    expect(loaded.udpPort).toBe(5300);
    expect(loaded.tireTempCelsiusThresholds).toBeUndefined();
    expect(loaded.tireHealthThresholds).toBeUndefined();
    expect(loaded.suspensionThresholds).toBeUndefined();
  });

  test("loadSettings migrates removed Codex selections without resetting other settings", () => {
    if (!existsSync(SETTINGS_DIR)) mkdirSync(SETTINGS_DIR, { recursive: true });
    writeFileSync(SETTINGS_PATH, JSON.stringify({
      onboardingComplete: true,
      udpPort: 5300,
      aiProvider: "codex",
      aiModel: "codex-analysis",
      aiThinkingBudget: 12000,
      chatProvider: "codex",
      chatModel: "codex-chat",
      chatThinkingBudget: 8000,
      autoTuneProvider: "codex",
      autoTuneModel: "codex-tune",
      driverProfileProvider: "codex",
      driverProfileModel: "codex-profile",
      driverProfileThinkingBudget: 6000,
      localEndpoint: "http://127.0.0.1:4321/v1",
      hiddenGames: ["ac", "acc"],
    }));

    const settings = loadSettings();

    expect(settings.aiProvider).toBe("");
    expect(settings.aiModel).toBe("");
    expect(settings.chatProvider).toBe("");
    expect(settings.chatModel).toBe("");
    expect(settings.autoTuneProvider).toBe("");
    expect(settings.autoTuneModel).toBe("");
    expect(settings.driverProfileProvider).toBe("");
    expect(settings.driverProfileModel).toBe("");
    expect(settings.aiThinkingBudget).toBe(12000);
    expect(settings.chatThinkingBudget).toBe(8000);
    expect(settings.driverProfileThinkingBudget).toBe(6000);
    expect(settings.onboardingComplete).toBe(true);
    expect(settings.localEndpoint).toBe("http://127.0.0.1:4321/v1");
    expect(settings.hiddenGames).toEqual(["ac", "acc"]);
  });

  test("migrates shipped Local provider selections to OpenAI-compatible", () => {
    if (!existsSync(SETTINGS_DIR)) mkdirSync(SETTINGS_DIR, { recursive: true });
    writeFileSync(SETTINGS_PATH, JSON.stringify({
      aiProvider: "local",
      chatProvider: "local",
      autoTuneProvider: "local",
      driverProfileProvider: "local",
      localEndpoint: "https://openrouter.ai/api/v1",
    }));

    const settings = loadSettings();

    expect(settings.aiProvider).toBe("openai-compatible");
    expect(settings.chatProvider).toBe("openai-compatible");
    expect(settings.autoTuneProvider).toBe("openai-compatible");
    expect(settings.driverProfileProvider).toBe("openai-compatible");
    expect(settings.localEndpoint).toBe("https://openrouter.ai/api/v1");
  });
});
describe("driver profile output budget", () => {
  let originalContent: string | null = null;

  beforeEach(() => {
    originalContent = existsSync(SETTINGS_PATH)
      ? readFileSync(SETTINGS_PATH, "utf-8")
      : null;
  });

  afterEach(() => {
    if (originalContent === null) {
      rmSync(SETTINGS_PATH, { force: true });
    } else {
      writeFileSync(SETTINGS_PATH, originalContent);
    }
  });

  test("rejects budgets outside supported bounds", () => {
    writeFileSync(SETTINGS_PATH, JSON.stringify({ driverProfileMaxOutputTokens: 511 }));
    expect(loadSettings().driverProfileMaxOutputTokens).toBe(5_000);
  });
});

describe("AI model discovery", () => {


  test("keeps local model discovery available when endpoint returns an error", async () => {
    const originalFetch = globalThis.fetch;
    const mockedFetch = Object.assign(
      async (..._args: Parameters<typeof fetch>): Promise<Response> => new Response("", { status: 503, statusText: "Unavailable" }),
      { preconnect: fetch.preconnect },
    ) satisfies typeof fetch;
    globalThis.fetch = mockedFetch;
    try {
      const response = await settingsRoutes.request("/api/ai-models?providers=openai-compatible");
      expect(response.status).toBe(200);
      const body = await response.json() as { "openai-compatible": unknown[]; _errors?: { "openai-compatible"?: string | null } };
      expect(body["openai-compatible"]).toEqual([]);
      expect(body._errors?.["openai-compatible"]).toContain("503");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

});

describe("recording frequency settings", () => {
  let originalContent: string | null;
  let originalFrequency = getRecordingFrequencyHz();

  beforeEach(() => {
    mkdirSync(SETTINGS_DIR, { recursive: true });
    originalContent = existsSync(SETTINGS_PATH) ? readFileSync(SETTINGS_PATH, "utf-8") : null;
    originalFrequency = getRecordingFrequencyHz();
    saveSettings({ ...loadSettings(), udpPort: 5301 });
  });

  afterEach(() => {
    rmSync(`${SETTINGS_PATH}.tmp`, { recursive: true, force: true });
    if (originalContent === null) rmSync(SETTINGS_PATH, { force: true });
    else writeFileSync(SETTINGS_PATH, originalContent);
    setRecordingFrequencyHz(originalFrequency);
  });

  test("opponent recording defaults on and explicit opt-out persists through unrelated updates", async () => {
    writeFileSync(SETTINGS_PATH, JSON.stringify({ driverName: "Legacy driver", udpPort: 5301 }));
    const defaults = await settingsRoutes.request("/api/settings");
    expect((await defaults.json()).recordLmuOpponents).toBe(true);
    for (const enabled of [false, true]) {
      const saved = await settingsRoutes.request("/api/settings", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recordLmuOpponents: enabled }),
      });
      expect(saved.status).toBe(200);
      expect(loadSettings().recordLmuOpponents).toBe(enabled);
      const unrelated = await settingsRoutes.request("/api/settings", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ driverName: "Updated driver" }),
      });
      expect(unrelated.status).toBe(200);
      expect(loadSettings().recordLmuOpponents).toBe(enabled);
    }
  });

  test("PUT /api/settings persists the unit preferences that GET returns", async () => {
    writeFileSync(SETTINGS_PATH, JSON.stringify({ unit: "metric", temperatureUnit: "C", udpPort: 5301 }));
    for (const [unit, temperatureUnit] of [["imperial", "F"], ["metric", "C"]] as const) {
      const saved = await settingsRoutes.request("/api/settings", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ unit, temperatureUnit }),
      });
      expect(saved.status).toBe(200);
      const read = await (await settingsRoutes.request("/api/settings")).json();
      expect(read).toMatchObject({ unit, temperatureUnit });
      expect(loadSettings()).toMatchObject({ unit, temperatureUnit });
    }
  });

  test("invalid and failed opponent preference saves preserve confirmed policy", async () => {
    saveSettings({ ...loadSettings(), recordLmuOpponents: false });
    const before = readFileSync(SETTINGS_PATH, "utf-8");
    for (const value of [null, "true", 1]) {
      const response = await settingsRoutes.request("/api/settings", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recordLmuOpponents: value }),
      });
      expect(response.status).toBe(400);
      expect(readFileSync(SETTINGS_PATH, "utf-8")).toBe(before);
    }
    mkdirSync(`${SETTINGS_PATH}.tmp`);
    const response = await settingsRoutes.request("/api/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recordLmuOpponents: true }),
    });
    expect(response.status).toBe(500);
    expect(loadSettings().recordLmuOpponents).toBe(false);
    expect(readFileSync(SETTINGS_PATH, "utf-8")).toBe(before);
  });

  test("defaults old settings to 100 without losing unrelated values", () => {
    writeFileSync(SETTINGS_PATH, JSON.stringify({ driverName: "Old install", udpPort: 5301 }));
    expect(loadSettings().recordingFrequencyHz).toBe(100);
    expect(loadSettings().driverName).toBe("Old install");
  });

  test("saves each numeric frequency and applies it to active capture", async () => {
    for (const frequencyHz of RECORDING_FREQUENCIES_HZ) {
      const response = await settingsRoutes.request("/api/settings", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recordingFrequencyHz: frequencyHz }),
      });
      expect(response.status).toBe(200);
      expect(loadSettings().recordingFrequencyHz).toBe(frequencyHz);
      expect(getRecordingFrequencyHz()).toBe(frequencyHz);
    }
    const response = await settingsRoutes.request("/api/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ driverName: "Unrelated update" }),
    });
    expect(response.status).toBe(200);
    expect(loadSettings().recordingFrequencyHz).toBe(100);
  });

  test("invalid requests and failed persistence cannot change active frequency", async () => {
    setRecordingFrequencyHz(70);
    for (const value of ["50", 0, 55, 101, null]) {
      expect(PartialSettingsSchema.safeParse({ recordingFrequencyHz: value }).success).toBe(false);
      const response = await settingsRoutes.request("/api/settings", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recordingFrequencyHz: value }),
      });
      expect(response.status).toBe(400);
      expect(getRecordingFrequencyHz()).toBe(70);
    }
    const before = readFileSync(SETTINGS_PATH, "utf-8");
    mkdirSync(`${SETTINGS_PATH}.tmp`);
    const response = await settingsRoutes.request("/api/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recordingFrequencyHz: 50 }),
    });
    expect(response.status).toBe(500);
    expect(getRecordingFrequencyHz()).toBe(70);
    expect(readFileSync(SETTINGS_PATH, "utf-8")).toBe(before);
  });

  test("validates the complete merged retention policy before persistence or socket effects", async () => {
    const initial = { ...loadSettings(), sessionDownsampleEnabled: true, sessionDownsampleAgeDays: 30 as const, sessionCleanupEnabled: true, sessionCleanupAgeDays: 90 as const };
    saveSettings(initial);
    const restart = spyOn(udpListener, "restart");
    try {
      for (const update of [
        { sessionCleanupAgeDays: 30 },
        { sessionDownsampleAgeDays: 90 },
        { sessionDownsampleAgeDays: 365, sessionCleanupAgeDays: 365 },
        { sessionDownsampleAgeDays: 90, sessionCleanupAgeDays: 30 },
      ]) {
        const before = readFileSync(SETTINGS_PATH, "utf-8");
        const activeHz = getRecordingFrequencyHz();
        const response = await settingsRoutes.request("/api/settings", {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...update, udpPort: 5302, recordingFrequencyHz: 50 }),
        });
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({
          code: "INVALID_RETENTION_POLICY",
          error: "Automatic deletion must be scheduled after automatic downsampling.",
        });
        expect(readFileSync(SETTINGS_PATH, "utf-8")).toBe(before);
        expect(getRecordingFrequencyHz()).toBe(activeHz);
        expect(restart).not.toHaveBeenCalled();
      }
      for (const disabled of ["sessionCleanupEnabled", "sessionDownsampleEnabled"] as const) {
        saveSettings(initial);
        const response = await settingsRoutes.request("/api/settings", {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ [disabled]: false, sessionCleanupAgeDays: 30 }),
        });
        expect(response.status).toBe(200);
        expect(loadSettings()[disabled]).toBe(false);
        expect(loadSettings().sessionCleanupAgeDays).toBe(30);
        const stored = readFileSync(SETTINGS_PATH, "utf-8");
        const enabling = await settingsRoutes.request("/api/settings", {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ [disabled]: true }),
        });
        expect(enabling.status).toBe(400);
        expect((await enabling.json()).code).toBe("INVALID_RETENTION_POLICY");
        expect(readFileSync(SETTINGS_PATH, "utf-8")).toBe(stored);
      }
      const response = await settingsRoutes.request("/api/settings", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionDownsampleEnabled: true, sessionDownsampleAgeDays: 30, sessionDownsampleFrequencyHz: 50, sessionCleanupEnabled: true, sessionCleanupAgeDays: 90 }),
      });
      expect(response.status).toBe(200);
      expect(loadSettings().sessionDownsampleEnabled).toBe(true);
      expect(loadSettings().sessionCleanupEnabled).toBe(true);
      expect(() => saveSettings({ ...initial, sessionCleanupAgeDays: 30 })).toThrow("Automatic deletion");
    } finally {
      restart.mockRestore();
    }
  });

  test("loads archival defaults and disables only deletion for externally conflicting policies", () => {
    writeFileSync(SETTINGS_PATH, JSON.stringify({ driverName: "Preserved", recordingFrequencyHz: 80 }));
    const defaults = loadSettings();
    expect(defaults.sessionDownsampleEnabled).toBe(false);
    expect(defaults.sessionDownsampleAgeDays).toBe(30);
    expect(defaults.sessionDownsampleFrequencyHz).toBe(50);
    writeFileSync(SETTINGS_PATH, JSON.stringify({
      ...defaults, sessionDownsampleEnabled: true, sessionDownsampleAgeDays: 90,
      sessionCleanupEnabled: true, sessionCleanupAgeDays: 30,
    }));
    const loaded = loadSettings();
    expect(loaded.sessionCleanupEnabled).toBe(false);
    expect(loaded.sessionDownsampleEnabled).toBe(true);
    expect(loaded.sessionDownsampleAgeDays).toBe(90);
    expect(loaded.sessionCleanupAgeDays).toBe(30);
    expect(loaded.recordingFrequencyHz).toBe(80);
    expect(loaded.driverName).toBe("Preserved");
  });

  test("proximity radar controls persist and reject out-of-range values", async () => {
    const defaults = loadSettings();
    expect(defaults.radioProximityRadarSensitivity).toBe(0.9);
    expect(defaults.radioProximityBeepMaxFrequencyHz).toBe(14);
    const response = await settingsRoutes.request("/api/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ radioProximityRadarSensitivity: 1.2, radioProximityBeepMaxFrequencyHz: 10 }),
    });
    expect(response.status).toBe(200);
    expect(loadSettings()).toMatchObject({ radioProximityRadarSensitivity: 1.2, radioProximityBeepMaxFrequencyHz: 10 });
    for (const body of [{ radioProximityRadarSensitivity: 1.6 }, { radioProximityBeepMaxFrequencyHz: 21 }]) {
      expect(PartialSettingsSchema.safeParse(body).success).toBe(false);
      const invalid = await settingsRoutes.request("/api/settings", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(invalid.status).toBe(400);
    }
    expect(loadSettings()).toMatchObject({ radioProximityRadarSensitivity: 1.2, radioProximityBeepMaxFrequencyHz: 10 });
  });
});
