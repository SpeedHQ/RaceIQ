import { chromium, expect, type Page } from "@playwright/test";
import type { VoiceServer } from "./server";

const SPEECH_SAMPLE_RATE = 24_000;

/** Notes when the first real speech is scheduled; nothing is replaced. */
function observeSpeech(speechSampleRate: number): void {
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (when = 0, ...rest: number[]) {
    const state = window as unknown as { __speechStartedAt?: number };
    if (this.buffer?.sampleRate === speechSampleRate) state.__speechStartedAt ??= Date.now() + Math.max(0, when - this.context.currentTime) * 1000;
    return start.call(this, when, ...rest);
  };
}

export async function openVoicePage(server: VoiceServer, microphone: string) {
  const browser = await chromium.launch({
    args: ["--autoplay-policy=no-user-gesture-required", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${microphone}%noloop`],
  });
  const context = await browser.newContext({ baseURL: server.url, viewport: { width: 1600, height: 1000 }, permissions: ["microphone"] });
  await context.addInitScript(observeSpeech, SPEECH_SAMPLE_RATE);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  return {
    page,
    errors,
    speechStartedAt: () => page.evaluate(() => (window as unknown as { __speechStartedAt?: number }).__speechStartedAt ?? null),
    close: () => browser.close(),
  };
}

/** Opens the chat of a seeded lap, answered by the scripted model. */
export async function openLapChat(page: Page, serverUrl: string, modelUrl: string): Promise<void> {
  const saved = await page.request.put(`${serverUrl}/api/settings`, {
    data: { aiProvider: "openai-compatible", aiModel: "local-model", chatProvider: "openai-compatible", chatModel: "local-model", localEndpoint: modelUrl },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const [lap] = (await (await page.request.get(`${serverUrl}/api/laps?gameId=fm-2023`)).json()) as { id: number; sessionId: number }[];
  expect(lap).toBeDefined();
  await page.goto(`/fm23/sessions/${lap!.sessionId}/replay/${lap!.id}?ai=1`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("textbox", { name: "Message input" })).toBeEditable();
}
