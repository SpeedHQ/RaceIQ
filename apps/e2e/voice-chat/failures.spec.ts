import { expect, test, type APIRequestContext } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmdirSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { startFakeModel, type FakeModel, type Reply } from "./support/llm";
import { openLapChat, openVoicePage, startVoice, typedChatWorks, useModel, voiceBar, type OpenOptions, type VoicePage } from "./support/page";
import { modelDir } from "./support/paths";
import { startVoiceServer, type VoiceServer } from "./support/server";
import { microphoneFile } from "./support/speech";

const ANSWER = "Typed and spoken answers both arrive on screen.";

/** A throwaway model directory that links to installed parts without copying or downloading them. */
function linkedModels(parts: Record<string, string>): { dir: string; remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "raceiq-voice-models-"));
  const links: string[] = [];
  for (const [target, source] of Object.entries(parts)) {
    const path = join(dir, target);
    mkdirSync(join(path, ".."), { recursive: true });
    if (target.endsWith(".onnx")) copyFileSync(join(modelDir, source), path);
    else {
      symlinkSync(join(modelDir, source), path, "junction");
      links.push(path);
    }
  }
  return {
    dir,
    remove: () => {
      for (const link of links) {
        // Unlink first: a recursive delete must never follow a link into the shared models.
        if (process.platform === "win32") rmdirSync(link);
        else unlinkSync(link);
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const installedRuntime = () => readdirSync(join(modelDir, "runtime")).find((name) => existsSync(join(modelDir, "runtime", name)))!;

async function scenario(
  request: APIRequestContext,
  name: string,
  env: Record<string, string>,
  options: OpenOptions & { reply?: Reply; language?: string },
  run: (context: { server: VoiceServer; voice: VoicePage; model: FakeModel }) => Promise<void>,
): Promise<void> {
  const server = await startVoiceServer(name, env);
  const model = await startFakeModel(() => options.reply ?? { text: ANSWER });
  try {
    await useModel(request, server.url, model.url, options.language ? { liveEngineerCalloutLanguage: options.language } : {});
    const voice = await openVoicePage(server, options.origin ? { ...options, origin: options.origin.replace("PORT", String(server.port)) } : options);
    try {
      await openLapChat(voice, request, server.url);
      await run({ server, voice, model });
      expect(voice.errors).toEqual([]);
    } finally {
      await voice.close();
    }
  } finally {
    await model.close();
    await server.stop();
  }
}

test("E2E-5 denied microphone", async ({ request }) => {
  await scenario(request, "denied", {}, { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream=deny"] }, async ({ voice }) => {
    await voice.page.getByRole("button", { name: "Start voice chat" }).click();
    await voice.page.getByRole("button", { name: "Start talking" }).click();
    await expect(voice.page.getByRole("alert")).toContainText("Microphone access was denied.");
    await typedChatWorks(voice, ANSWER);
  });
});

test("E2E-5 insecure origin", async ({ request }) => {
  await scenario(request, "insecure", {}, { origin: "http://raceiq.test:PORT", args: ["--host-resolver-rules=MAP raceiq.test 127.0.0.1"] }, async ({ voice }) => {
    expect(await voice.page.evaluate(() => window.isSecureContext)).toBe(false);
    await voice.page.getByRole("button", { name: "Start voice chat" }).click();
    await expect(voice.page.getByRole("alert")).toContainText("The microphone needs a secure page.");
    await expect(voice.page.getByRole("button", { name: "Start talking" })).toHaveCount(0);
    await typedChatWorks(voice, ANSWER);
  });
});

for (const missing of [
  { title: "French without its model", name: "french", language: "fr", parts: () => ({ [`runtime/${installedRuntime()}`]: `runtime/${installedRuntime()}`, "parakeet-110m": "parakeet-110m", "silero_vad.onnx": "silero_vad.onnx" }) },
  { title: "EC-13 runtime older than the pinned version", name: "old-runtime", language: "en", parts: () => ({ [`runtime/1.0.0${installedRuntime().slice(installedRuntime().indexOf("-"))}`]: `runtime/${basename(installedRuntime())}`, "parakeet-110m": "parakeet-110m", "parakeet-0.6b-v3": "parakeet-0.6b-v3", "silero_vad.onnx": "silero_vad.onnx" }) },
]) {
  test(`E2E-5 ${missing.title}`, async ({ request }) => {
    const models = linkedModels(missing.parts());
    try {
      await scenario(request, missing.name, { RACEIQ_VOICE_CHAT_MODEL_DIR: models.dir }, { language: missing.language, microphone: microphoneFile(missing.name, [], 2) }, async ({ voice }) => {
        await voice.page.getByRole("button", { name: "Start voice chat" }).click();
        await expect(voice.page.getByText("Not installed")).toBeVisible();
        await expect(voice.page.getByRole("button", { name: "Install speech model" })).toBeVisible();
        await expect(voice.page.getByRole("button", { name: "Start talking" })).toHaveCount(0);
        console.log(`E2E-5 ${missing.name}: ${await voice.page.getByText(/^Speech model:/).textContent()}`);
        expect((await voice.audio()).tracks.live).toBe(0);
        await typedChatWorks(voice, ANSWER);
      });
    } finally {
      models.remove();
    }
  });
}

test("E2E-5 failed download", async ({ request }) => {
  const models = linkedModels({});
  const dead = "http://127.0.0.1:9/";
  try {
    await scenario(request, "download", { RACEIQ_VOICE_CHAT_MODEL_DIR: models.dir, RACEIQ_VOICE_CHAT_MODEL_URL: dead, RACEIQ_VOICE_CHAT_RUNTIME_URL: dead }, { microphone: microphoneFile("download", [], 2) }, async ({ voice }) => {
      await voice.page.getByRole("button", { name: "Start voice chat" }).click();
      await voice.page.getByRole("button", { name: "Install speech model" }).click();
      const failure = voice.page.getByText(/Speech model install failed: .+/);
      await expect(failure).toBeVisible();
      console.log(`E2E-5 download: ${await failure.textContent()}`);
      await expect(voice.page.getByRole("button", { name: "Retry install" })).toBeVisible();
      await expect(voiceBar(voice.page).getByRole("status")).toHaveCount(0);
      expect((await voice.audio()).tracks.live).toBe(0);
      await typedChatWorks(voice, ANSWER);
    });
  } finally {
    models.remove();
  }
});

test("E2E-5 speech engine removed", async ({ request }) => {
  const engines = mkdtempSync(join(tmpdir(), "raceiq-voice-engines-"));
  try {
    await scenario(request, "no-tts", { RACEIQ_LIVE_ENGINEER_DIR: engines }, { microphone: microphoneFile("no-tts", [[6, "braking"]], 12) }, async ({ voice }) => {
      await startVoice(voice.page);
      await expect(voice.page.getByRole("alert")).toContainText("The speech engine isn’t installed.", { timeout: 60_000 });
      await expect(voice.page.getByText(ANSWER).first()).toBeVisible();
      await expect(voiceBar(voice.page).getByRole("status")).toHaveText("Listening");
      await typedChatWorks(voice, ANSWER);
    });
  } finally {
    rmSync(engines, { recursive: true, force: true });
  }
});

/** This server's Pocket TTS processes only, never another RaceIQ's. */
function speechEnginePids(serverPid: number): number[] {
  const table = process.platform === "win32"
    ? execFileSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.Name)\" }"], { encoding: "utf8" })
    : execFileSync("ps", ["-eo", "pid=,ppid=,comm="], { encoding: "utf8" });
  const processes = table.trim().split("\n").map((line) => {
    const [pid, parent, ...name] = line.trim().split(/\s+/);
    return { pid: Number(pid), parent: Number(parent), name: name.join(" ") };
  });
  const tree = new Set([serverPid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const entry of processes) {
      if (tree.has(entry.parent) && !tree.has(entry.pid)) {
        tree.add(entry.pid);
        grew = true;
      }
    }
  }
  return processes.filter((entry) => tree.has(entry.pid) && /pocket/i.test(entry.name)).map((entry) => entry.pid);
}

test("E2E-5 speech engine killed mid-reply", async ({ request }) => {
  const sentence = (index: number) => `Sentence ${index} explains ${"how to brake later, carry more speed through the apex and open the throttle earlier, ".repeat(5)}on the long final corner.`;
  const text = [1, 2, 3].map(sentence).join(" ");
  await scenario(request, "killed", {}, { reply: { text, chunkMs: 5 }, microphone: microphoneFile("killed", [[14, "braking"]], 20) }, async ({ server, voice }) => {
    // The engine starts on demand; warm it so its process can be found before the reply needs it.
    expect((await request.get(`${server.url}/api/live-engineer/tts`)).ok()).toBe(true);
    await expect.poll(() => speechEnginePids(server.pid).length, { timeout: 60_000 }).toBeGreaterThan(0);
    await startVoice(voice.page);
    const engines = speechEnginePids(server.pid);
    // The response headers arrive while the rest of the sentence is still being generated.
    await voice.page.waitForResponse((response) => response.url().endsWith("/api/live-engineer/tts/stream") && response.ok(), { timeout: 60_000 });
    for (const pid of engines) process.kill(pid, "SIGKILL");
    const alert = voice.page.getByRole("alert");
    await expect(alert).toContainText(/speech engine|Couldn’t speak/, { timeout: 60_000 });
    console.log(`E2E-5 killed engine: ${await alert.textContent()}`);
    await expect(voice.page.getByText(/Sentence 3 explains/).first()).toBeVisible();
    await expect(voiceBar(voice.page).getByRole("status")).toHaveText("Listening", { timeout: 90_000 });
    await typedChatWorks(voice, "Sentence 3 explains");
  });
});
