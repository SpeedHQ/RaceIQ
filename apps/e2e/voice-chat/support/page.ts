import { chromium, expect, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { z } from "zod";
import type { VoiceServer } from "./server";

interface PlayedAudio {
  speech: boolean;
  /** The sentence whose synthesis produced this chunk; speech is requested one sentence at a time. */
  text: string;
  start: number;
  end: number;
  stoppedAt: number | null;
}

interface AudioLog {
  /** Speech heard on the fake microphone, in epoch milliseconds. */
  heard: { start: number; end: number }[];
  /** Scheduled audio; `speech` is the chat voice, everything else is the radio, one entry per uninterrupted sound. */
  played: PlayedAudio[];
  tracks: { live: number; ended: number };
}

export interface VoicePage {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  spoken: string[];
  chatRequests: { at: number; body: string }[];
  frames: { at: number; type: string; text?: string }[];
  errors: string[];
  audio: () => Promise<AudioLog>;
  close: () => Promise<void>;
}

/** Observes the real microphone stream and audio scheduling; nothing is replaced. */
function observeAudio(): void {
  const log = { heard: [] as { start: number; end: number }[], played: [] as PlayedAudio[] };
  const tracks: MediaStreamTrack[] = [];
  const now = () => performance.timeOrigin + performance.now();
  Object.assign(window, { __voiceLog: log, __voiceTracks: tracks });

  let sentence = "";
  const originalFetch = window.fetch.bind(window);
  window.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await originalFetch(input, init);
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith("/api/live-engineer/tts/stream") && response.ok) sentence = (JSON.parse(String(init?.body)) as { text: string }).text;
    return response;
  }, window.fetch);

  const start = AudioBufferSourceNode.prototype.start;
  const stop = AudioBufferSourceNode.prototype.stop;
  const entries = new WeakMap<AudioBufferSourceNode, (typeof log.played)[number]>();
  // The radio arrives as 20 ms packets at 48 kHz; packets scheduled back to back are one sound.
  let radio: { entry: PlayedAudio; endsAt: number } | null = null;
  const logRadioPacket = (when: number, currentTime: number, duration: number) => {
    if (radio && Math.abs(when - radio.endsAt) < 0.001) radio.entry.end += duration * 1000;
    else {
      const at = now() + Math.max(0, when - currentTime) * 1000;
      radio = { entry: { speech: false, text: "", start: at, end: at + duration * 1000, stoppedAt: null }, endsAt: when };
      log.played.push(radio.entry);
    }
    radio.endsAt = when + duration;
  };
  AudioBufferSourceNode.prototype.start = function (when = 0, offset?: number, duration?: number) {
    if (this.buffer?.sampleRate === 48000) logRadioPacket(when, this.context.currentTime, this.buffer.duration);
    else if (this.buffer && this.buffer.duration > 0.05) {
      const at = now() + Math.max(0, when - this.context.currentTime) * 1000;
      const entry = { speech: this.buffer.sampleRate === 24000, text: sentence, start: at, end: at + this.buffer.duration * 1000, stoppedAt: null };
      entries.set(this, entry);
      log.played.push(entry);
    }
    if (duration !== undefined) return start.call(this, when, offset, duration);
    return start.call(this, when, offset ?? 0);
  };
  AudioBufferSourceNode.prototype.stop = function (when?: number) {
    const entry = entries.get(this);
    if (entry && now() < entry.end) entry.stoppedAt ??= now();
    return stop.call(this, when);
  };

  const media = navigator.mediaDevices;
  if (!media) return;
  const getUserMedia = media.getUserMedia.bind(media);
  media.getUserMedia = async (constraints) => {
    const stream = await getUserMedia(constraints);
    tracks.push(...stream.getAudioTracks());
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    context.createMediaStreamSource(stream.clone()).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    let current: (typeof log.heard)[number] | null = null;
    setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      const rms = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
      if (rms < 0.02) {
        if (current && now() - current.end > 500) current = null;
        return;
      }
      if (current) current.end = now();
      else log.heard.push((current = { start: now(), end: now() }));
    }, 5);
    return stream;
  };
}

export interface OpenOptions {
  microphone?: string;
  origin?: string;
  args?: string[];
}

export async function openVoicePage(server: VoiceServer, options: OpenOptions = {}): Promise<VoicePage> {
  const origin = options.origin ?? server.url;
  const browser = await chromium.launch({
    args: [
      "--autoplay-policy=no-user-gesture-required",
      ...(options.microphone
        ? ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${options.microphone}%noloop`]
        : []),
      ...(options.args ?? []),
    ],
  });
  const context = await browser.newContext({ baseURL: origin, viewport: { width: 1600, height: 1000 }, permissions: options.microphone ? ["microphone"] : [] });
  await context.addInitScript(observeAudio);
  const page = await context.newPage();
  const spoken: string[] = [];
  const chatRequests: VoicePage["chatRequests"] = [];
  const frames: VoicePage["frames"] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    const path = new URL(request.url()).pathname;
    if (path === "/api/live-engineer/tts/stream") spoken.push(z.object({ text: z.string() }).parse(request.postDataJSON()).text);
    if (/^\/api\/laps\/\d+\/chat$/.test(path)) chatRequests.push({ at: Date.now(), body: request.postData() ?? "" });
  });
  page.on("websocket", (socket) => {
    if (!socket.url().endsWith("/api/voice-chat/listen")) return;
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string") return;
      const message = JSON.parse(payload) as { type: string; text?: string };
      frames.push({ at: Date.now(), type: message.type, text: message.text });
    });
  });
  return {
    browser,
    context,
    page,
    spoken,
    chatRequests,
    frames,
    errors,
    audio: () => page.evaluate(() => {
      const state = window as unknown as { __voiceLog: Omit<AudioLog, "tracks">; __voiceTracks: MediaStreamTrack[] };
      const ended = state.__voiceTracks.filter((track) => track.readyState === "ended").length;
      return { ...state.__voiceLog, tracks: { live: state.__voiceTracks.length - ended, ended } };
    }),
    close: () => browser.close(),
  };
}

export async function useModel(request: APIRequestContext, serverUrl: string, modelUrl: string, extra: Record<string, unknown> = {}): Promise<void> {
  const response = await request.put(`${serverUrl}/api/settings`, {
    data: { aiProvider: "openai-compatible", aiModel: "local-model", chatProvider: "openai-compatible", chatModel: "local-model", localEndpoint: modelUrl, ...extra },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

export async function openLapChat(voice: VoicePage, request: APIRequestContext, serverUrl: string): Promise<{ lapId: number; path: string }> {
  const laps = (await (await request.get(`${serverUrl}/api/laps?gameId=fm-2023`)).json()) as { id: number; sessionId: number }[];
  expect(laps.length).toBeGreaterThan(0);
  const lap = laps[0];
  expect((await request.delete(`${serverUrl}/api/laps/${lap.id}/chat`)).ok()).toBe(true);
  const path = `/fm23/sessions/${lap.sessionId}/replay/${lap.id}?ai=1`;
  await voice.page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(messageInput(voice.page)).toBeEditable();
  return { lapId: lap.id, path };
}

export const messageInput = (page: Page) => page.getByRole("textbox", { name: "Message input" });
export const voiceBar = (page: Page) => page.getByRole("group", { name: "Voice chat" });

/** Turns voice chat on; the fake microphone file starts playing when this resolves. */
export async function startVoice(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Start voice chat" }).click();
  await expect(voiceBar(page).getByRole("status")).toHaveText("Listening", { timeout: 60_000 });
}

export async function typedChatWorks(voice: VoicePage, reply: string): Promise<void> {
  const replies = voice.page.getByText(reply);
  const before = await replies.count();
  await messageInput(voice.page).fill("Typed question");
  await messageInput(voice.page).press("Enter");
  await expect.poll(() => replies.count(), { timeout: 30_000 }).toBeGreaterThan(before);
}
