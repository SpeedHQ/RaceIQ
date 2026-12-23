import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { LIVE_ENGINEER_CALLOUT_LANGUAGES } from "@raceiq/shared/platform/i18n/callout-languages";

declare global {
  interface Window {
    radioAudioProbe: { contexts: number; started: number; stopped: number; closed: number; oscillators: number };
  }
}

function silentWav(): Buffer {
  const samples = 240;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(36 + samples * 2, 4); header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(24_000, 24); header.writeUInt32LE(48_000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36); header.writeUInt32LE(samples * 2, 40);
  return Buffer.concat([header, Buffer.alloc(samples * 2)]);
}

async function installAudioProbe(page: Page, playbackMs: number) {
  await page.addInitScript((durationMs) => {
    const probe = { contexts: 0, started: 0, stopped: 0, closed: 0, oscillators: 0 };
    class TestAudioContext {
      state = "running";
      currentTime = 0;
      destination = {};
      constructor() { probe.contexts += 1; }
      async resume() { this.state = "running"; }
      async close() { this.state = "closed"; probe.closed += 1; }
      createGain() { return { gain: { value: 1, setValueAtTime() {} }, connect() {} }; }
      createStereoPanner() { return { pan: { value: 0 }, connect() {} }; }
      createOscillator() {
        probe.oscillators += 1;
        const chain = { connect() { return chain; } };
        return { type: "", frequency: { value: 0 }, connect() { return chain; }, start() {}, stop() {} };
      }
      createBiquadFilter() { return { frequency: { value: 0 }, connect() {} }; }
      createDynamicsCompressor() { return { threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 }, connect() {} }; }
      createWaveShaper() { return { connect() {} }; }
      async decodeAudioData() { return { duration: durationMs / 1000, getChannelData: () => new Float32Array([0, 0.5, 0]) }; }
      createBufferSource() {
        return {
          buffer: null, onended: null as (() => void) | null, connect() {},
          start() { probe.started += 1; if (durationMs < 1000) setTimeout(() => this.onended?.(), durationMs); },
          stop() { probe.stopped += 1; this.onended?.(); },
        };
      }
    }
    Object.defineProperty(window, "AudioContext", { value: TestAudioContext });
    Object.assign(window, { radioAudioProbe: probe });
  }, playbackMs);
}

async function enableLiveEngineer(page: Page, settingsPatch: Record<string, unknown>) {
  await page.route("**/api/auth/status", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { features: Record<string, unknown> };
    await route.fulfill({ response, json: { ...body, features: { ...body.features, liveSpotterEngineer: true } } });
  });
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

function voiceLine(overrides: Record<string, unknown>) {
  return JSON.stringify({
    type: "live-engineer-voice-line",
    protocolVersion: 3,
    mode: "automatic",
    priority: "high",
    sourceSequence: 1,
    sessionId: "session-1",
    timelineEpoch: 1,
    createdSessionTimeMs: 0,
    expiresSessionTimeMs: 600_000,
    ...overrides,
  });
}

test("proximity beep volume setting previews a blip and persists", async ({ page }) => {
  const puts = await enableLiveEngineer(page, { radioProximityBeepVolume: 0.5 });
  await installAudioProbe(page, 30);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Sound", exact: true }).click();
  const volume = page.getByLabel(/^Proximity beep volume/);
  await expect(volume).toHaveValue("50");
  await volume.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(volume).toHaveValue("49");
  await expect.poll(() => puts.filter((patch) => "radioProximityBeepVolume" in patch)).toEqual([{ radioProximityBeepVolume: 0.49 }]);
  await expect.poll(() => page.evaluate(() => window.radioAudioProbe.oscillators)).toBeGreaterThan(0);
});

test("radio keeps a playing spotter line alive across unrelated toggles", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  await installAudioProbe(page, 60_000);
  await enableLiveEngineer(page, { radioSpotterEnabled: true, radioRaceEngineerEnabled: false });
  const synthesized: unknown[] = [];
  await page.route("**/api/live-engineer/tts", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { state: "ready" } });
    synthesized.push(route.request().postDataJSON());
    return route.fulfill({ body: silentWav(), contentType: "audio/wav" });
  });
  let socket: WebSocketRoute | null = null;
  await page.routeWebSocket(/\/ws\?radio=1/, (ws) => { socket = ws; });

  await page.goto("/live", { waitUntil: "domcontentloaded" });
  const radio = page.getByRole("button", { name: "Radio", exact: true });
  await expect(radio).toBeVisible();
  await radio.click();
  await page.getByRole("tab", { name: "F1 25" }).click();
  const spotter = page.getByRole("switch", { name: "Spotter" });
  await expect(spotter).toHaveAttribute("aria-checked", "true");
  await expect(spotter).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(spotter).toHaveCount(0);
  await expect.poll(() => socket !== null).toBe(true);
  socket!.send(voiceLine({ deliveryId: "delivery-1", decisionId: "decision-1", family: "spotter", segmentIds: ["spotter.car-left"], text: "Car left" }));
  await expect.poll(() => synthesized).toEqual([{ text: "Car left" }]);
  await expect.poll(() => page.evaluate(() => window.radioAudioProbe.started)).toBe(1);

  await radio.click();
  const raceEngineer = page.getByRole("switch", { name: "Race Engineer" });
  await expect(raceEngineer).toHaveAttribute("aria-checked", "false");
  await raceEngineer.click();
  await expect(raceEngineer).toHaveAttribute("aria-checked", "true");

  await expect.poll(() => page.evaluate(() => ({ ...window.radioAudioProbe }))).toEqual({ contexts: 1, started: 1, stopped: 0, closed: 0, oscillators: 0 });
  expect(browserErrors.errors).toEqual([]);
});

test("spotter, race-engineer and opponent-pace lines all play through live TTS and settings report engine status", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  await installAudioProbe(page, 30);
  await enableLiveEngineer(page, { radioSpotterEnabled: true, radioRaceEngineerEnabled: true, radioStaticEnabled: false, pocketTtsPath: "" });
  const synthesized: unknown[] = [];
  // Callout languages are selectable only once their voice pack is installed; CI has none downloaded.
  await page.route("**/api/live-engineer/voice-packs", async (route) => {
    try {
      const response = await route.fetch();
      const collection = await response.json() as { packs: Array<{ language: string; requiredVersion: string; installedVersion: string | null }> };
      const template = collection.packs[0]!;
      const packs = LIVE_ENGINEER_CALLOUT_LANGUAGES.map((language) => ({ ...(collection.packs.find((pack) => pack.language === language) ?? template), language, installedVersion: template.requiredVersion }));
      await route.fulfill({ response, json: { ...collection, packs } });
    } catch (error) {
      // A refetch can still be in flight when the test closes the page.
      if (!page.isClosed()) throw error;
    }
  });
  await page.route("**/api/live-engineer/tts", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { state: "unavailable", reason: "executable-missing", detail: "pocket-tts not found on PATH" } });
    synthesized.push(route.request().postDataJSON());
    return route.fulfill({ body: silentWav(), contentType: "audio/wav" });
  });
  let socket: WebSocketRoute | null = null;
  const statuses: Array<{ type: string; deliveryId: string; status?: string; reason?: string }> = [];
  await page.routeWebSocket(/\/ws\?radio=1/, (ws) => {
    socket = ws;
    ws.onMessage((message) => {
      const parsed = JSON.parse(String(message)) as { type: string; deliveryId: string; status?: string; reason?: string };
      if (parsed.type === "live-engineer-delivery-status") statuses.push(parsed);
    });
  });

  await page.goto("/live", { waitUntil: "domcontentloaded" });
  await expect.poll(() => socket !== null).toBe(true);
  const lines = [
    { deliveryId: "delivery-spotter", family: "spotter", segmentIds: ["spotter.car-left"], text: "Car left" },
    { deliveryId: "delivery-engineer", family: "race-engineer", segmentIds: ["engineer.box"], text: "Box this lap" },
    { deliveryId: "delivery-pace", family: "opponent-pace", segmentIds: ["lap.lead.your-lap-was"], text: "Lap time, one thirty-two four." },
  ];
  for (const [index, line] of lines.entries()) {
    socket!.send(voiceLine({ ...line, decisionId: `decision-${index}`, sourceSequence: index + 1 }));
    await expect.poll(() => synthesized.length).toBe(index + 1);
    await expect.poll(() => statuses.filter((entry) => entry.deliveryId === line.deliveryId).map((entry) => entry.status)).toEqual(["started", "completed"]);
  }
  expect(synthesized).toEqual(lines.map((line) => ({ text: line.text })));
  expect(await page.evaluate(() => window.radioAudioProbe.started)).toBe(3);

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Race Engineer", exact: true }).click();
  await page.getByRole("tab", { name: "Language", exact: true }).click();
  await expect(page.getByText("Pocket TTS unavailable: pocket-tts not found on PATH")).toBeVisible();
  const calloutLanguage = page.getByRole("combobox", { name: "Callout language" });
  await expect(calloutLanguage).toHaveValue("Default (English)");
  await calloutLanguage.locator("..").getByRole("button", { name: "Show options" }).click();
  await expect(page.getByRole("option")).toHaveText(["Default (English)", "English", "Deutsch", "Français", "Italiano", "Español", "Português", "Nederlands"]);
  await page.getByRole("option", { name: "Deutsch" }).click();
  await expect(calloutLanguage).toHaveValue("Deutsch");
  socket!.send(JSON.stringify({ type: "live-engineer-radio-greeting", language: "de" }));
  await expect.poll(() => synthesized.length).toBe(lines.length + 1);
  expect(["Hey, hier ist dein Ingenieur. Ich bin per Funk für dich da. Los geht's auf die Strecke.", "Funk ist live, ich bin bei dir. Auf ein gutes Rennen."]).toContainEqual((synthesized.at(-1) as { text: string }).text);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Race Engineer", exact: true }).click();
  await page.getByRole("tab", { name: "Language", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Callout language" })).toHaveValue("Deutsch");
  expect(browserErrors.errors).toEqual([]);
});

test("a failed synthesis reports tts-unavailable instead of falling back to clips", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  await installAudioProbe(page, 30);
  await enableLiveEngineer(page, { radioRaceEngineerEnabled: true, radioStaticEnabled: false });
  await page.route("**/api/live-engineer/tts", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { state: "ready" } });
    return route.fulfill({ status: 503, json: { error: "unavailable" } });
  });
  let socket: WebSocketRoute | null = null;
  const statuses: Array<{ type: string; status?: string; reason?: string }> = [];
  await page.routeWebSocket(/\/ws\?radio=1/, (ws) => {
    socket = ws;
    ws.onMessage((message) => {
      const parsed = JSON.parse(String(message)) as { type: string; status?: string; reason?: string };
      if (parsed.type === "live-engineer-delivery-status") statuses.push(parsed);
    });
  });
  await page.goto("/live", { waitUntil: "domcontentloaded" });
  await expect.poll(() => socket !== null).toBe(true);
  socket!.send(voiceLine({ deliveryId: "delivery-fail", decisionId: "decision-fail", family: "race-engineer", segmentIds: ["engineer.box"], text: "Box this lap" }));
  await expect.poll(() => statuses.map((entry) => `${entry.status}:${entry.reason}`)).toEqual(["failed:tts-unavailable"]);
  expect(await page.evaluate(() => window.radioAudioProbe.started)).toBe(0);
  expect(browserErrors.errors.filter((message) => !message.includes("503"))).toEqual([]);
});
