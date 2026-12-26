import { expect, test, type APIRequestContext } from "@playwright/test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import { startFakeModel } from "../support/fake-model";
import { messageInput, openLapChat, openVoicePage, startVoice, typedChatWorks, useModel, voiceBar, type VoicePage } from "./support/page";
import { startVoiceServer, type VoiceServer } from "./support/server";
import { microphoneFile, type Phrase } from "./support/speech";

const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;
const long = Array.from({ length: 20 }, (_, index) => `Point ${index + 1} is about braking a little later and getting on the throttle sooner.`).join(" ");

/** Refuses and records everything a process tries to send off this machine. */
async function startBlockingProxy() {
  const attempts: { at: number; target: string }[] = [];
  const proxy = createServer((request, response) => {
    attempts.push({ at: Date.now(), target: `${request.method} ${request.url}` });
    response.writeHead(502).end();
  });
  proxy.on("connect", (request, socket) => {
    // Clients drop a refused tunnel abruptly.
    socket.on("error", () => socket.destroy());
    attempts.push({ at: Date.now(), target: `CONNECT ${request.url}` });
    socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
  const listening = Promise.withResolvers<void>();
  proxy.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const address = proxy.address() as AddressInfo;
  const url = `http://127.0.0.1:${address.port}`;
  const env: Record<string, string> = { NO_PROXY: "localhost,127.0.0.1,::1", no_proxy: "localhost,127.0.0.1,::1" };
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) env[name] = url;
  const close = () => {
    const closed = Promise.withResolvers<void>();
    proxy.closeAllConnections();
    proxy.close(() => closed.resolve());
    return closed.promise;
  };
  return { attempts, env, close };
}

test("E2E-3 a full turn makes no request beyond this machine", async ({ request }) => {
  const proxy = await startBlockingProxy();
  const server = await startVoiceServer("offline", proxy.env);
  const model = await startFakeModel(() => ({ text: "Brake later into the first corner. Then open the throttle earlier.", chunkMs: 40 }));
  try {
    await useModel(request, server.url, model.url);
    const voice = await openVoicePage(server, { microphone: microphoneFile("offline", [[6, "braking"]], 12) });
    const blocked: { at: number; target: string }[] = [];
    try {
      await voice.context.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (!url.protocol.startsWith("http") || LOOPBACK.test(url.hostname)) return route.continue();
        blocked.push({ at: Date.now(), target: url.href });
        return route.abort();
      });
      voice.page.on("websocket", (socket) => {
        if (!LOOPBACK.test(new URL(socket.url()).hostname)) blocked.push({ at: Date.now(), target: socket.url() });
      });
      await openLapChat(voice, request, server.url);
      // The app checks GitHub for updates ten seconds after it starts, with or without voice chat.
      await expect.poll(() => proxy.attempts.some((entry) => entry.target.includes("api.github.com")), { timeout: 30_000 }).toBe(true);
      const from = Date.now();
      await startVoice(voice.page);
      await expect.poll(async () => (await voice.audio()).played.some((entry) => entry.speech), { timeout: 60_000 }).toBe(true);
      await expect(voiceBar(voice.page).getByRole("status")).toHaveText("Listening", { timeout: 60_000 });
      expect(voice.chatRequests).toHaveLength(1);
      console.log(`E2E-3 browser non-loopback attempts: ${JSON.stringify(blocked.map((entry) => entry.target))}`);
      console.log(`E2E-3 server and engine attempts before voice chat: ${JSON.stringify(proxy.attempts.filter((entry) => entry.at < from).map((entry) => entry.target))}`);
      console.log(`E2E-3 server and engine attempts during voice chat: ${JSON.stringify(proxy.attempts.filter((entry) => entry.at >= from).map((entry) => entry.target))}`);
      expect(blocked).toEqual([]);
      expect(proxy.attempts.filter((entry) => entry.at >= from)).toEqual([]);
    } finally {
      await voice.close();
    }
  } finally {
    await model.close();
    await server.stop();
    await proxy.close();
  }
});

async function speaking(request: APIRequestContext, server: VoiceServer, run: (voice: VoicePage) => Promise<void>): Promise<void> {
  const model = await startFakeModel(() => ({ text: long, chunkMs: 20 }));
  try {
    await useModel(request, server.url, model.url);
    const voice = await openVoicePage(server, { microphone: microphoneFile("leave", [[6, "braking"]], 12) });
    try {
      await openLapChat(voice, request, server.url);
      await startVoice(voice.page);
      await expect.poll(async () => (await voice.audio()).played.some((entry) => entry.speech), { timeout: 60_000 }).toBe(true);
      await run(voice);
      expect(voice.errors).toEqual([]);
    } finally {
      await voice.close();
    }
  } finally {
    await model.close();
  }
}

async function expectSilentAndReleased(voice: VoicePage, from: number): Promise<void> {
  await voice.page.waitForTimeout(3000);
  const audio = await voice.audio();
  expect(audio.tracks).toEqual({ live: 0, ended: 1 });
  expect(audio.played.filter((entry) => entry.speech && (entry.stoppedAt ?? entry.end) > from + 500)).toEqual([]);
}

test.describe("E2E-6 leaving voice chat releases the microphone and stops audio", () => {
  let server: VoiceServer;
  test.beforeAll(async () => {
    server = await startVoiceServer("leave");
  });
  test.afterAll(() => server?.stop());

  test("closing voice mode", async ({ request }) => {
    await speaking(request, server, async (voice) => {
      const from = Date.now();
      await voice.page.getByRole("button", { name: "Stop voice chat" }).first().click();
      await expect(voiceBar(voice.page)).toHaveCount(0);
      await expectSilentAndReleased(voice, from);
    });
  });

  test("changing route", async ({ request }) => {
    await speaking(request, server, async (voice) => {
      const from = Date.now();
      await voice.page.locator("a[href='/fm23/sessions']").first().click();
      await expect(voice.page).toHaveURL(/\/fm23\/sessions$/);
      await expectSilentAndReleased(voice, from);
    });
  });

  test("the microphone track ending", async ({ request }) => {
    await speaking(request, server, async (voice) => {
      const from = Date.now();
      await voice.page.evaluate(() => {
        for (const track of (window as unknown as { __voiceTracks: MediaStreamTrack[] }).__voiceTracks) {
          track.stop();
          track.dispatchEvent(new Event("ended"));
        }
      });
      await expect(voice.page.getByRole("alert")).toContainText("The microphone disconnected, so voice chat ended.");
      await expectSilentAndReleased(voice, from);
    });
  });
});

test("E2E-8 with voice off, text chat and the other pages behave as before", async ({ request }) => {
  const server = await startVoiceServer("voice-off");
  const model = await startFakeModel(() => ({ text: "A plain answer." }));
  try {
    await useModel(request, server.url, model.url);
    const voice = await openVoicePage(server, { microphone: microphoneFile("voice-off", [], 2) });
    try {
      await openLapChat(voice, request, server.url);
      await typedChatWorks(voice, "A plain answer.");
      await expect(messageInput(voice.page)).toBeEditable();
      expect(voice.chatRequests).toHaveLength(1);
      expect(JSON.parse(voice.chatRequests[0].body)).not.toHaveProperty("voice");
      expect(model.calls[0].body).not.toContain("read aloud");
      await voice.page.goto("/fm23/sessions", { waitUntil: "networkidle" });
      expect(voice.spoken).toEqual([]);
      expect(voice.frames).toEqual([]);
      expect((await voice.audio()).tracks).toEqual({ live: 0, ended: 0 });
      expect(voice.errors).toEqual([]);
    } finally {
      await voice.close();
    }
  } finally {
    await model.close();
    await server.stop();
  }
});

interface ReplayRun {
  replayed: number;
  messages: number;
  durationMs: number;
  p50GapMs: number;
  p95GapMs: number;
  maxGapMs: number;
}

async function replay(request: APIRequestContext, server: VoiceServer): Promise<ReplayRun> {
  const arrivals: number[] = [];
  const socket = new WebSocket(`ws://localhost:${server.port}/ws`);
  const opened = Promise.withResolvers<unknown>();
  socket.onopen = opened.resolve;
  socket.onerror = opened.reject;
  await opened.promise;
  let recording = false;
  socket.onmessage = () => { if (recording) arrivals.push(performance.now()); };
  recording = true;
  const response = await request.post(`${server.url}/api/dev/replay/fm-2023-2026-04-09T21-55-03-186Z?packets=600&intervalMs=100`, { timeout: 150_000 });
  recording = false;
  socket.close();
  expect(response.ok(), await response.text()).toBe(true);
  const gaps = arrivals.slice(1).map((time, index) => time - arrivals[index]).sort((left, right) => left - right);
  const at = (share: number) => Math.round(gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * share))] * 10) / 10;
  return {
    replayed: z.object({ replayedPacketCount: z.number() }).parse(await response.json()).replayedPacketCount,
    messages: arrivals.length,
    durationMs: Math.round(arrivals.at(-1)! - arrivals[0]),
    p50GapMs: at(0.5),
    p95GapMs: at(0.95),
    maxGapMs: at(1),
  };
}

test("E2E-9 voice turns do not slow telemetry handling or broadcast", async ({ request }) => {
  test.setTimeout(420_000);
  const server = await startVoiceServer("replay");
  const model = await startFakeModel(() => ({ text: "Brake later into the first corner. Then open the throttle earlier.", chunkMs: 40 }));
  try {
    await useModel(request, server.url, model.url);
    const phrases: Phrase[] = ["braking", "exit", "tyres", "gear", "speed", "braking", "exit"];
    const voice = await openVoicePage(server, { microphone: microphoneFile("replay", phrases.map((phrase, index) => [4 + index * 9, phrase]), 70) });
    try {
      await openLapChat(voice, request, server.url);
      const without = await replay(request, server);
      await startVoice(voice.page);
      const during = await replay(request, server);
      console.log(`E2E-9 without voice ${JSON.stringify(without)}`);
      console.log(`E2E-9 with ${voice.chatRequests.length} voice turns ${JSON.stringify(during)}`);
      expect(voice.chatRequests.length).toBeGreaterThanOrEqual(4);
      expect(during.replayed).toBe(without.replayed);
      expect(Math.abs(during.messages - without.messages)).toBeLessThanOrEqual(without.messages * 0.01);
      expect(during.durationMs).toBeLessThanOrEqual(without.durationMs * 1.05);
      expect(during.p95GapMs).toBeLessThanOrEqual(without.p95GapMs + 20);
    } finally {
      await voice.close();
    }
  } finally {
    await model.close();
    await server.stop();
  }
});
