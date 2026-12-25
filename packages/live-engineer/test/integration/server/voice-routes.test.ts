import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLiveEngineerTtsEngine } from "../../../server/tts-engine";
import type { LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { createLiveEngineerVoiceLibrary, type PackVoice } from "../../../server/voice-library";
import { createLiveEngineerVoiceRoutes } from "../../../server/voice-routes";

const fakeExecutable = join(import.meta.dir, "../../support/fake-pocket-tts.ts");
const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function harness(options: { pack?: PackVoice[]; pocketTtsPath?: string; language?: LiveEngineerCalloutLanguage } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "raceiq-voices-"));
  const settings = {
    pocketTtsPath: options.pocketTtsPath ?? fakeExecutable,
    liveEngineerVoiceIds: {} as Partial<Record<LiveEngineerCalloutLanguage, string>>,
    liveEngineerCalloutLanguage: options.language ?? "en" as LiveEngineerCalloutLanguage | "default",
  };
  const greetings: string[] = [];
  const library = createLiveEngineerVoiceLibrary({
    dataDir,
    packVoices: (language) => (options.pack ?? []).filter((voice) => voice.language === language),
    loadSettings: () => settings,
    saveSelectedVoiceId: (language, voiceId) => { settings.liveEngineerVoiceIds[language] = voiceId; },
    onVoiceSelected: () => greetings.push(Object.values(settings.liveEngineerVoiceIds).join(",")),
    resolveOnPath: () => null,
    buildCommand: (_executable, args) => [process.execPath, fakeExecutable, ...args],
  });
  const engine = createLiveEngineerTtsEngine({
    loadSettings: () => settings,
    resolveInstalledVoice: (language) => library.selectedVoicePath(language),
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
  const list = async () => (await call("")).json() as Promise<{ language: string; selectedVoiceId: string; voices: Array<{ voiceId: string; source: string; gender?: string }> }>;
  return { dataDir, settings, greetings, engine, call, upload, list };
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
  expect(state.voices.map((entry) => entry.source)).toEqual(["custom"]);
  expect(h.settings.liveEngineerVoiceIds).toEqual({ en: voice.voiceId });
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
  expect((await h.list()).voices).toHaveLength(0);
  const missing = await harness({ pocketTtsPath: join(tmpdir(), "no-such-pocket-tts") });
  const unavailable = await missing.upload("ok");
  expect(unavailable.status).toBe(503);
  expect(await unavailable.json()).toEqual({ error: "unavailable", reason: "executable-missing" });
});

test("select, delete and fallback", async () => {
  const pack: PackVoice[] = [
    { voiceId: "pack-a", displayName: "Pack A", language: "en", gender: "female", path: join(tmpdir(), "pack-a.safetensors"), isDefault: true },
    { voiceId: "pack-b", displayName: "Pack B", language: "en", gender: "male", path: join(tmpdir(), "pack-b.safetensors"), isDefault: false },
  ];
  const h = await harness({ pack });
  expect((await h.list()).selectedVoiceId).toBe("pack-a");
  const select = (voiceId: string) => h.call("/selected", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ voiceId }) });
  expect(await (await select("pack-b")).json()).toEqual({ selectedVoiceId: "pack-b" });
  expect((await select("nope")).status).toBe(404);
  const { voiceId } = await (await h.upload("Mine")).json() as { voiceId: string };
  expect((await h.call("/pack-b", { method: "DELETE" })).status).toBe(400);
  expect((await h.call("/missing", { method: "DELETE" })).status).toBe(404);
  expect((await h.call(`/${voiceId}`, { method: "DELETE" })).status).toBe(204);
  expect((await h.list()).selectedVoiceId).toBe("pack-a");
  expect((await h.list()).voices.some((entry) => entry.voiceId === voiceId)).toBe(false);
  await select("pack-a");
  expect((await h.list()).selectedVoiceId).toBe("pack-a");
  expect(h.greetings).toEqual(["pack-b", voiceId, "pack-a"]);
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
  expect(first).toBe("stock");
  expect(second).toContain(`${voiceId}.safetensors`);
  expect(third).toBe(first);
});

const germanPack = (dir: string): PackVoice[] => [
  { voiceId: "de-lena", displayName: "Lena", language: "de", gender: "female", path: join(dir, "de-lena.wav"), isDefault: false },
  { voiceId: "de-jonas", displayName: "Jonas", language: "de", gender: "male", path: join(dir, "de-jonas.wav"), isDefault: true },
  { voiceId: "fr-lea", displayName: "Léa", language: "fr", gender: "female", path: join(dir, "fr-lea.wav"), isDefault: true },
];

test("voice list is filtered to the callout language and custom uploads stay English", async () => {
  const h = await harness({ pack: germanPack(tmpdir()), language: "de" });
  const german = await h.list();
  expect(german.language).toBe("de");
  expect(german.voices.map((voice) => [voice.voiceId, voice.gender])).toEqual([["de-lena", "female"], ["de-jonas", "male"]]);
  expect(german.selectedVoiceId).toBe("de-jonas");
  h.settings.liveEngineerCalloutLanguage = "en";
  const english = await h.list();
  expect(english.language).toBe("en");
  expect(english.voices.map((voice) => voice.source)).toEqual([]);
  h.settings.liveEngineerCalloutLanguage = "fr";
  expect((await h.list()).voices.map((voice) => voice.voiceId)).toEqual(["fr-lea"]);
});

test("selecting stores per language, rejects other-language voices, and drives the wav path passed to serve", async () => {
  const pack = germanPack(tmpdir());
  const h = await harness({ pack, language: "de" });
  const select = (voiceId: string) => h.call("/selected", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ voiceId }) });
  expect((await select("fr-lea")).status).toBe(404);
  expect((await select("aussie-short")).status).toBe(404);
  await h.engine.synthesize("Eins.");
  expect((await select("de-lena")).status).toBe(200);
  expect(h.settings.liveEngineerVoiceIds).toEqual({ de: "de-lena" });
  expect(h.greetings).toEqual(["de-lena"]);
  await h.engine.synthesize("Zwei.");
  h.settings.liveEngineerVoiceIds.de = "gone";
  await h.engine.synthesize("Drei.");
  const [first, second, third] = (await readFile(join(h.dataDir, "voices.log"), "utf8")).trim().split("\n");
  expect(first).toBe(pack[1]!.path);
  expect(second).toBe(pack[0]!.path);
  expect(third).toBe(first);
});

test("a language without pack voices omits --default-voice", async () => {
  const h = await harness({ pack: germanPack(tmpdir()), language: "es" });
  expect((await h.list())).toMatchObject({ language: "es", selectedVoiceId: "", voices: [] });
  await h.engine.synthesize("Uno.");
  expect((await readFile(join(h.dataDir, "voices.log"), "utf8")).trim()).toBe("stock");
});
