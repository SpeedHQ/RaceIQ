import { expect, test, type WebSocketRoute } from "@playwright/test";
import { createHash } from "node:crypto";
import audioCatalog from "@raceiq/live-engineer-core/contracts/audio-catalog-version.json" with { type: "json" };
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";

const LIVE_ENGINEER_AUDIO_CATALOG_VERSION = audioCatalog.catalogVersion;

declare global {
  interface Window {
    radioAudioProbe: { contexts: number; started: number; stopped: number; closed: number };
  }
}

const voicePackStatus = {
  state: "ready",
  requiredVersion: "1.0.0",
  installedVersion: "1.0.0",
  requiredEngineVersion: 1,
  installedEngineVersion: 1,
  language: "en",
  downloadUrl: "https://example.invalid/voice-pack.zip",
  requiredCatalogVersion: LIVE_ENGINEER_AUDIO_CATALOG_VERSION,
  installedCatalogVersion: LIVE_ENGINEER_AUDIO_CATALOG_VERSION,
  installedLanguage: "en",
  latestVersion: "1.0.0",
  updateAvailable: false,
};

test("radio keeps a playing spotter line alive across voice-pack refetches and unrelated toggles", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  await page.addInitScript(() => {
    const probe = { contexts: 0, started: 0, stopped: 0, closed: 0 };
    class TestAudioContext {
      state = "running";
      currentTime = 0;
      destination = {};
      constructor() { probe.contexts += 1; }
      async resume() { this.state = "running"; }
      async close() { this.state = "closed"; probe.closed += 1; }
      createGain() { return { gain: { value: 1 }, connect() {} }; }
      createBiquadFilter() { return { frequency: { value: 0 }, connect() {} }; }
      createDynamicsCompressor() { return { threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 }, connect() {} }; }
      createWaveShaper() { return { connect() {} }; }
      async decodeAudioData() { return { duration: 60, getChannelData: () => new Float32Array([0, 0.5, 0]) }; }
      createBufferSource() {
        return {
          buffer: null, onended: null as (() => void) | null, connect() {},
          start() { probe.started += 1; },
          stop() { probe.stopped += 1; this.onended?.(); },
        };
      }
    }
    Object.defineProperty(window, "AudioContext", { value: TestAudioContext });
    Object.assign(window, { radioAudioProbe: probe });
  });

  await page.route("**/api/auth/status", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { features: Record<string, unknown> };
    await route.fulfill({ response, json: { ...body, features: { ...body.features, liveSpotterEngineer: true } } });
  });
  let settings: Record<string, unknown> | null = null;
  await page.route("**/api/settings", async (route) => {
    if (!settings) {
      const response = await route.fetch({ method: "GET" });
      settings = { ...await response.json() as Record<string, unknown>, radioSpotterEnabled: true, radioRaceEngineerEnabled: false };
    }
    if (route.request().method() === "PUT") settings = { ...settings, ...route.request().postDataJSON() as Record<string, unknown> };
    await route.fulfill({ json: settings });
  });
  let statusRequests = 0;
  await page.route("**/api/live-engineer/voice-pack", async (route) => {
    statusRequests += 1;
    await route.fulfill({ json: voicePackStatus });
  });
  const bytes = Buffer.from([1, 2, 3]);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await page.route("**/audio/live-engineer/qwen-v3/manifest.json", (route) => route.fulfill({ json: {
    catalogVersion: LIVE_ENGINEER_AUDIO_CATALOG_VERSION,
    clips: [{ segmentId: "spotter.car-left", path: "test.wav", sha256, durationMs: 60_000 }],
    fullLines: [],
  } }));
  await page.route("**/audio/live-engineer/qwen-v3/test.wav", (route) => route.fulfill({ body: bytes, contentType: "audio/wav" }));
  let socket: WebSocketRoute | null = null;
  await page.routeWebSocket("**/ws", (ws) => { socket = ws; });

  await page.goto("/live", { waitUntil: "domcontentloaded" });
  const radio = page.getByRole("button", { name: "Radio", exact: true });
  await expect(radio).toBeVisible();
  await radio.click();
  const spotter = page.getByRole("switch", { name: "Spotter" });
  await expect(spotter).toHaveAttribute("aria-checked", "true");
  await expect(spotter).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(spotter).toHaveCount(0);
  await expect.poll(() => socket !== null).toBe(true);
  socket!.send(JSON.stringify({
    type: "live-engineer-voice-line",
    protocolVersion: 3,
    deliveryId: "delivery-1",
    decisionId: "decision-1",
    family: "spotter",
    mode: "automatic",
    priority: "high",
    sourceSequence: 1,
    sessionId: "session-1",
    timelineEpoch: 1,
    createdSessionTimeMs: 0,
    expiresSessionTimeMs: 600_000,
    catalogVersion: LIVE_ENGINEER_AUDIO_CATALOG_VERSION,
    segmentIds: ["spotter.car-left"],
  }));
  await expect.poll(() => page.evaluate(() => window.radioAudioProbe.started)).toBe(1);
  const requestsBeforeDialog = statusRequests;

  await radio.click();
  const raceEngineer = page.getByRole("switch", { name: "Race Engineer" });
  await expect(raceEngineer).toHaveAttribute("aria-checked", "false");
  await raceEngineer.click();
  await expect(raceEngineer).toHaveAttribute("aria-checked", "true");
  await page.getByRole("switch", { name: "Text callouts" }).click();
  await expect.poll(() => statusRequests).toBeGreaterThan(requestsBeforeDialog);

  await expect.poll(() => page.evaluate(() => ({ ...window.radioAudioProbe }))).toEqual({ contexts: 1, started: 1, stopped: 0, closed: 0 });
  expect(browserErrors.errors).toEqual([]);
});
