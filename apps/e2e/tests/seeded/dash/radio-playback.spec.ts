import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { RADIO_AUDIO_FORMAT_MESSAGE, RADIO_AUDIO_PACKET_BYTES } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { LIVE_ENGINEER_CALLOUT_LANGUAGES } from "@raceiq/shared/platform/i18n/callout-languages";

const FAKE_POCKET_TTS = resolve(import.meta.dirname, "../../../../../packages/live-engineer/test/support/fake-pocket-tts.ts");
const DIRECT_AUDIO = /^ws:\/\/[^/]+\/audio\?/;
const RELAYED_AUDIO = /\/api\/live-engineer\/audio\?/;

// Playwright's own `evaluate` calls count as user activation, so only real input may unlock audio here.
async function requireGestureForAudio(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let gesture = false;
    for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, () => { gesture = true; }, true);
    window.AudioContext = class extends AudioContext {
      constructor(options?: AudioContextOptions) {
        super(options);
        if (!gesture) void super.suspend();
      }
      override async resume() {
        if (gesture) await super.resume();
      }
    };
  });
}

declare global {
  interface Window {
    radioPacketsScheduled: number;
  }
}

interface AudioSocketLog {
  direct: boolean;
  closed: boolean;
  ready: boolean[];
  audiblePackets: number;
}

interface RadioLog {
  sockets: AudioSocketLog[];
  speaking: boolean[];
}

const lastSocket = (log: RadioLog) => log.sockets.at(-1);
const audiblePackets = (log: RadioLog) => log.sockets.reduce((total, socket) => total + socket.audiblePackets, 0);

/** Records the real radio traffic of a page. Call before navigating. */
function observeRadio(page: Page): RadioLog {
  const log: RadioLog = { sockets: [], speaking: [] };
  page.on("websocket", (ws) => {
    if (new URL(ws.url()).pathname === "/ws") {
      ws.on("framereceived", ({ payload }) => {
        if (typeof payload !== "string" || !payload.includes("live-engineer-radio-state")) return;
        log.speaking.push((JSON.parse(payload) as { speaking: boolean }).speaking);
      });
      return;
    }
    const direct = DIRECT_AUDIO.test(ws.url());
    if (!direct && !RELAYED_AUDIO.test(ws.url())) return;
    const socket: AudioSocketLog = { direct, closed: false, ready: [], audiblePackets: 0 };
    log.sockets.push(socket);
    ws.on("close", () => { socket.closed = true; });
    ws.on("framesent", ({ payload }) => { socket.ready.push((JSON.parse(String(payload)) as { ready: boolean }).ready); });
    ws.on("framereceived", ({ payload }) => {
      if (typeof payload === "string") return;
      expect(payload.byteLength).toBe(RADIO_AUDIO_PACKET_BYTES);
      if (payload.some((byte) => byte !== 0)) socket.audiblePackets += 1;
    });
  });
  return log;
}

/** Counts packets the page hands to its real audio context. */
async function countScheduledPackets(page: Page) {
  await page.addInitScript(() => {
    window.radioPacketsScheduled = 0;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.buffer?.sampleRate === 48_000) window.radioPacketsScheduled += 1;
      return start.apply(this, args);
    };
  });
}

const scheduledPackets = (page: Page) => page.evaluate(() => window.radioPacketsScheduled);

async function enableLiveEngineerFeature(page: Page) {
  await page.route("**/api/auth/status", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { features: Record<string, unknown> };
    await route.fulfill({ response, json: { ...body, features: { ...body.features, liveSpotterEngineer: true } } });
  });
}

/** Answers settings requests in the page, so the server keeps its own. */
async function isolateSettings(page: Page, settingsPatch: Record<string, unknown>) {
  let settings: Record<string, unknown> | null = null;
  const puts: Record<string, unknown>[] = [];
  await page.route("**/api/settings", async (route) => {
    if (!settings) {
      const response = await route.fetch({ method: "GET" });
      settings = { ...await response.json() as Record<string, unknown>, ...settingsPatch };
    }
    if (route.request().method() === "PUT") {
      const patch = route.request().postDataJSON() as Record<string, unknown>;
      puts.push(patch);
      settings = { ...settings, ...patch };
    }
    await route.fulfill({ json: settings });
  });
  return puts;
}

async function openSoundSettings(page: Page) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Sound", exact: true }).click();
}

test("proximity beep preview plays through the backend stream once a gesture allows sound", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  const puts = await isolateSettings(page, { radioProximityBeepVolume: 0.5 });
  await countScheduledPackets(page);
  await requireGestureForAudio(page);
  const radio = observeRadio(page);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect.poll(() => lastSocket(radio)).toMatchObject({ direct: true, ready: [false] });
  await expect.poll(() => radio.sockets.map((socket) => socket.closed)).toEqual([true, false]);

  await openSoundSettings(page);
  await expect.poll(() => lastSocket(radio)?.ready).toEqual([false, true]);
  const volume = page.getByLabel(/^Proximity beep volume/);
  await expect(volume).toHaveValue("50");
  await volume.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(volume).toHaveValue("49");
  await expect.poll(() => puts.filter((patch) => "radioProximityBeepVolume" in patch)).toEqual([{ radioProximityBeepVolume: 0.49 }]);
  await expect.poll(() => audiblePackets(radio)).toBeGreaterThan(0);
  await expect.poll(() => scheduledPackets(page)).toBeGreaterThan(0);
  expect(browserErrors.errors).toEqual([]);
});

test("radio audio is relayed when the direct port is blocked", async ({ page }) => {
  await isolateSettings(page, { radioProximityBeepVolume: 0.5 });
  await countScheduledPackets(page);
  let blocked = 0;
  await page.routeWebSocket(DIRECT_AUDIO, (ws) => {
    blocked += 1;
    void ws.close();
  });
  const radio = observeRadio(page);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await openSoundSettings(page);
  await expect.poll(() => blocked).toBe(1);
  const relay = () => radio.sockets.find((socket) => !socket.direct);
  await expect.poll(() => relay()?.ready.at(-1)).toBe(true);
  const volume = page.getByLabel(/^Proximity beep volume/);
  await volume.focus();
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => relay()?.audiblePackets ?? 0).toBeGreaterThan(0);
  await expect.poll(() => scheduledPackets(page)).toBeGreaterThan(0);
  expect(relay()?.closed).toBe(false);
});

test.describe("with a speech engine", () => {
  const touched = ["pocketTtsPath", "radioVolume", "radioStaticEnabled"] as const;
  let original: Record<string, unknown> = {};

  test.beforeAll(async ({ request }, testInfo) => {
    const executable = testInfo.outputPath(process.platform === "win32" ? "fake-pocket-tts.exe" : "fake-pocket-tts");
    execFileSync("bun", ["build", "--compile", FAKE_POCKET_TTS, "--outfile", executable], { env: { ...process.env, BUN_OPTIONS: undefined } });
    const settings = await (await request.get("/api/settings")).json() as Record<string, unknown>;
    original = Object.fromEntries(touched.map((key) => [key, settings[key]]));
    const saved = await request.put("/api/settings", { data: { pocketTtsPath: executable, radioVolume: 0.8, radioStaticEnabled: true } });
    expect(saved.ok()).toBe(true);
    await expect.poll(async () => (await (await request.get("/api/live-engineer/tts")).json() as { state: string }).state, { timeout: 30_000 }).toBe("ready");
  });

  test.afterAll(async ({ request }) => {
    await request.put("/api/settings", { data: original });
  });

  test("a volume change plays a test line on one page while every page learns that the radio is speaking", async ({ context, request }) => {
    const pages = [await context.newPage(), await context.newPage()];
    const logs = pages.map(observeRadio);
    for (const [index, page] of pages.entries()) {
      await enableLiveEngineerFeature(page);
      await page.goto("/live", { waitUntil: "domcontentloaded" });
      await page.getByRole("button", { name: "Radio", exact: true }).click();
      await expect.poll(() => lastSocket(logs[index]!)).toMatchObject({ direct: true, closed: false });
      await expect.poll(() => lastSocket(logs[index]!)?.ready.at(-1)).toBe(true);
      await expect.poll(() => logs[index]!.speaking.at(-1)).toBe(false);
    }

    const volume = pages[1]!.getByLabel(/^Radio volume/);
    await expect(volume).toHaveValue("80");
    await volume.focus();
    await pages[1]!.keyboard.press("ArrowLeft");
    for (const log of logs) await expect.poll(() => log.speaking.slice(-2)).toEqual([true, false]);
    expect(audiblePackets(logs[0]!)).toBeGreaterThan(0);
    expect(audiblePackets(logs[1]!)).toBe(0);
    await expect(volume).toHaveValue("79");

    await pages[0]!.close();
    await expect.poll(async () => {
      await request.post("/api/live-engineer/radio-test", { data: { volume: 0.5 } });
      return audiblePackets(logs[1]!);
    }).toBeGreaterThan(0);
  });
});

test("streamed audio keeps playing across a callout toggle and opening settings", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  await enableLiveEngineerFeature(page);
  await isolateSettings(page, { radioSpotterEnabled: true, radioRaceEngineerEnabled: false });
  await countScheduledPackets(page);
  const sockets: WebSocketRoute[] = [];
  let ready = false;
  await page.routeWebSocket(RELAYED_AUDIO, (ws) => {
    sockets.push(ws);
    ws.onMessage((message) => { ready = (JSON.parse(String(message)) as { ready: boolean }).ready; });
    ws.send(JSON.stringify({ type: "audio-endpoint", protocolVersion: 1, port: null }));
    ws.send(JSON.stringify(RADIO_AUDIO_FORMAT_MESSAGE));
  });
  const playPacket = async () => {
    const before = await scheduledPackets(page);
    sockets[0]!.send(Buffer.alloc(RADIO_AUDIO_PACKET_BYTES, 1));
    await expect.poll(() => scheduledPackets(page)).toBeGreaterThan(before);
  };

  await page.goto("/live", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Radio", exact: true }).click();
  await expect.poll(() => ready).toBe(true);
  await playPacket();
  await page.getByRole("tab", { name: "F1 25" }).click();
  const raceEngineer = page.getByRole("tabpanel", { name: "F1" }).getByRole("switch", { name: "Race Engineer" });
  await expect(raceEngineer).toHaveAttribute("aria-checked", "false");
  await raceEngineer.click();
  await expect(raceEngineer).toHaveAttribute("aria-checked", "true");
  await playPacket();
  await page.keyboard.press("Escape");
  await expect(raceEngineer).toHaveCount(0);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await playPacket();
  expect(sockets).toHaveLength(1);
  expect(browserErrors.errors).toEqual([]);
});

test("Race Engineer settings report the speech engine and keep the chosen callout language", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  await enableLiveEngineerFeature(page);
  await isolateSettings(page, { radioSpotterEnabled: true, radioRaceEngineerEnabled: true, pocketTtsPath: "" });
  // Callout languages are selectable only once their voice pack is installed; CI has none downloaded.
  await page.route("**/api/live-engineer/voice-packs", async (route) => {
    const response = await route.fetch();
    const collection = await response.json() as { packs: Array<{ language: string; requiredVersion: string; installedVersion: string | null }> };
    const template = collection.packs[0]!;
    const packs = LIVE_ENGINEER_CALLOUT_LANGUAGES.map((language) => ({ ...(collection.packs.find((pack) => pack.language === language) ?? template), language, installedVersion: template.requiredVersion }));
    await route.fulfill({ response, json: { ...collection, packs } });
  });
  await page.route("**/api/live-engineer/tts", (route) => route.fulfill({ json: { state: "unavailable", reason: "executable-missing", detail: "pocket-tts not found on PATH" } }));
  const openLanguageSettings = async () => {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Race Engineer", exact: true }).click();
    await page.getByRole("tab", { name: "Language", exact: true }).click();
  };

  await page.goto("/live", { waitUntil: "domcontentloaded" });
  await openLanguageSettings();
  await expect(page.getByText("Pocket TTS unavailable: pocket-tts not found on PATH")).toBeVisible();
  const calloutLanguage = page.getByRole("combobox", { name: "Callout language" });
  await expect(calloutLanguage).toHaveValue("Default (English)");
  await calloutLanguage.locator("..").getByRole("button", { name: "Show options" }).click();
  await expect(page.getByRole("option")).toHaveText(["Default (English)", "English", "Deutsch", "Français", "Italiano", "Español", "Português", "Nederlands"]);
  await page.getByRole("option", { name: "Deutsch" }).click();
  await expect(calloutLanguage).toHaveValue("Deutsch");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Race Engineer", exact: true }).click();
  await page.getByRole("tab", { name: "Language", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Callout language" })).toHaveValue("Deutsch");
  expect(browserErrors.errors).toEqual([]);
  // A refetch can still be in flight; its handler must finish before the page closes.
  await page.unrouteAll({ behavior: "wait" });
});
