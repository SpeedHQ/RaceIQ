import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLiveEngineerTtsEngine } from "../../server/tts-engine";
import { createLiveEngineerVoiceLibrary, type PackVoice } from "../../server/voice-library";
import { createLiveEngineerVoiceRoutes } from "../../server/voice-routes";

const fakeExecutable = join(import.meta.dir, "fake-pocket-tts.ts");
const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function harness(options: { pack?: PackVoice[]; pocketTtsPath?: string } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "raceiq-voices-"));
  const settings = { pocketTtsPath: options.pocketTtsPath ?? fakeExecutable, liveEngineerVoiceId: "" };
  const library = createLiveEngineerVoiceLibrary({
    dataDir,
    packVoices: () => options.pack ?? [],
    loadSettings: () => settings,
    saveSelectedVoiceId: (voiceId) => { settings.liveEngineerVoiceId = voiceId; },
    resolveOnPath: () => null,
    buildCommand: (_executable, args) => [process.execPath, fakeExecutable, ...args],
  });
  const engine = createLiveEngineerTtsEngine({
    loadSettings: () => settings,
    resolveInstalledVoice: () => library.selectedVoicePath(),
    dataDir,
    resolveOnPath: () => null,
    buildCommand: (_executable, args) => [process.execPath, fakeExecutable, ...args, "--voice-log", join(dataDir, "voices.log")],
    startupTimeoutMs: 10_000,
  });
  cleanups.push(() => engine.stop(), () => rm(dataDir, { recursive: true, force: true }));
  const app = createLiveEngineerVoiceRoutes(library);
  const call = (path: string, init?: RequestInit) => app.fetch(new Request(`http://localhost/api/live-engineer/voices${path}`, init));
  const upload = (name: string, filename = "me.wav", size = 64) => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(size)], filename));
    form.set("name", name);
    return call("", { method: "POST", body: form });
  };
  const list = async () => (await call("")).json() as Promise<{ selectedVoiceId: string; voices: Array<{ voiceId: string; source: string }> }>;
  return { dataDir, settings, engine, call, upload, list };
}

test("upload exports, lists, selects, and leaves no temp audio", async () => {
  const h = await harness();
  const response = await h.upload("My Voice!");
  expect(response.status).toBe(201);
  const voice = await response.json() as { voiceId: string; displayName: string; source: string };
  expect(voice).toMatchObject({ displayName: "My Voice!", source: "custom" });
  expect(voice.voiceId).toMatch(/^custom-my-voice-[a-f0-9]{6}$/);
  const custom = join(h.dataDir, "live-engineer", "voices", "custom");
  expect((await readdir(custom)).sort()).toEqual([`${voice.voiceId}.safetensors`, "voices.json"]);
  const state = await h.list();
  expect(state.selectedVoiceId).toBe(voice.voiceId);
  expect(state.voices.map((entry) => entry.source)).toEqual(["built-in", "custom"]);
  expect(h.settings.liveEngineerVoiceId).toBe(voice.voiceId);
});

test("upload validation and export failures", async () => {
  const h = await harness();
  expect(await (await h.upload("")).json()).toEqual({ error: "invalid-name" });
  expect(await (await h.upload("x".repeat(41))).json()).toEqual({ error: "invalid-name" });
  expect(await (await h.upload("ok", "notes.txt")).json()).toEqual({ error: "invalid-audio" });
  expect(await (await h.upload("ok", "big.wav", 25 * 1024 * 1024 + 1)).json()).toEqual({ error: "too-large" });
  const failed = await h.upload("ok", "fail.wav", 1);
  expect(failed.status).toBe(422);
  expect(await failed.json()).toEqual({ error: "export-failed", detail: "cannot clone voice" });
  expect((await h.list()).voices).toHaveLength(1);
  const missing = await harness({ pocketTtsPath: join(tmpdir(), "no-such-pocket-tts") });
  const unavailable = await missing.upload("ok");
  expect(unavailable.status).toBe(503);
  expect(await unavailable.json()).toEqual({ error: "unavailable", reason: "executable-missing" });
});

test("select, delete and fallback", async () => {
  const pack: PackVoice[] = [
    { voiceId: "pack-a", displayName: "Pack A", path: join(tmpdir(), "pack-a.safetensors"), isDefault: true },
    { voiceId: "pack-b", displayName: "Pack B", path: join(tmpdir(), "pack-b.safetensors"), isDefault: false },
  ];
  const h = await harness({ pack });
  expect((await h.list()).selectedVoiceId).toBe("pack-a");
  const select = (voiceId: string) => h.call("/selected", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ voiceId }) });
  expect(await (await select("pack-b")).json()).toEqual({ selectedVoiceId: "pack-b" });
  expect((await select("nope")).status).toBe(404);
  const { voiceId } = await (await h.upload("Mine")).json() as { voiceId: string };
  expect((await h.call("/pack-b", { method: "DELETE" })).status).toBe(400);
  expect((await h.call("/aussie-short", { method: "DELETE" })).status).toBe(400);
  expect((await h.call("/missing", { method: "DELETE" })).status).toBe(404);
  expect((await h.call(`/${voiceId}`, { method: "DELETE" })).status).toBe(204);
  expect((await h.list()).selectedVoiceId).toBe("pack-a");
  expect((await h.list()).voices.some((entry) => entry.voiceId === voiceId)).toBe(false);
  await select("aussie-short");
  expect((await h.list()).selectedVoiceId).toBe("aussie-short");
});

test("engine speaks with the selected custom voice and restarts on change", async () => {
  const h = await harness();
  const log = join(h.dataDir, "voices.log");
  await h.engine.synthesize("One.");
  const { voiceId } = await (await h.upload("Mine")).json() as { voiceId: string };
  await h.engine.synthesize("Two.");
  await h.call(`/${voiceId}`, { method: "DELETE" });
  await h.engine.synthesize("Three.");
  const [first, second, third] = (await readFile(log, "utf8")).trim().split("\n");
  expect(first).toContain("aussie-short.safetensors");
  expect(second).toContain(`${voiceId}.safetensors`);
  expect(third).toBe(first);
});
