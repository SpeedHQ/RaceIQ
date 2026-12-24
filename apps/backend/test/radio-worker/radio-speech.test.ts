import { afterEach, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import { renderGreeting, urgentPhrases } from "@raceiq/live-engineer-core/live-engineer-renderer";
import { createLiveEngineerTtsEngine } from "@raceiq/live-engineer/server";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import type { RadioToMain } from "../../src/radio-worker/protocol";
import { RadioSpeech } from "../../src/radio-worker/speech";
import { followRadioSettings } from "../../src/runtime/live-engineer";
import { radioWorker } from "../../src/runtime/radio";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

test("urgent lines the engine prepared need no request until the voice changes", async () => {
  const fakeExecutable = join(import.meta.dir, "../../../../packages/live-engineer/test/server/fake-pocket-tts.ts");
  let voice: string | null = null;
  const engine = createLiveEngineerTtsEngine({
    loadSettings: () => ({ pocketTtsPath: fakeExecutable, liveEngineerCalloutLanguage: "en" as const }),
    resolveInstalledVoice: () => voice,
    resolveOnPath: () => null,
    buildCommand: (_executable, args) => [process.execPath, fakeExecutable, ...args],
    startupTimeoutMs: 10_000,
  });
  cleanups.push(() => engine.stop());
  const requests: RadioToMain[] = [];
  const speech = new RadioSpeech((message) => requests.push(message));
  const [text] = urgentPhrases("en");
  const prepared = Promise.withResolvers<void>();
  engine.subscribePrewarmed({
    ready(readyText, wav) {
      speech.addPrewarmed(readyText, wav);
      if (readyText === text) prepared.resolve();
    },
    cleared: () => speech.clearPrewarmed(),
  });
  engine.warm();
  await prepared.promise;
  expect((await speech.synthesize(text, new AbortController().signal)).byteLength).toBeGreaterThan(0);
  expect(requests).toEqual([]);

  voice = fakeExecutable;
  engine.status();
  const abort = new AbortController();
  const pending = speech.synthesize(text, abort.signal);
  expect(requests).toEqual([{ type: "synthesize", id: 0, text }]);
  abort.abort();
  await expect(pending).rejects.toThrow();
  expect(requests.at(-1)).toEqual({ type: "synthesize-abort", id: 0 });
}, 20_000);

test("greets in the new language only when the effective callout language changes", () => {
  const saved = loadSettings({ syncLaunchOnLogin: false });
  const announce = spyOn(radioWorker, "announce").mockImplementation(() => {});
  const save = (patch: Partial<typeof saved>) => saveSettings({ ...loadSettings({ syncLaunchOnLogin: false }), ...patch });
  const greetings = (language: "pt" | "de") => Array.from({ length: 50 }, (_, seed) => renderGreeting({ language, seed: String(seed) }));
  save({ language: "en", liveEngineerCalloutLanguage: "default", radioRaceEngineerEnabled: true, radioGameCallouts: {}, radioVolume: 0.4 });
  const unfollow = followRadioSettings();
  cleanups.push(() => { unfollow(); announce.mockRestore(); saveSettings(saved); });

  save({ language: "pt-BR" });
  expect(announce).toHaveBeenCalledTimes(1);
  expect(greetings("pt")).toContain(announce.mock.calls[0][0]);
  expect(announce.mock.calls[0][1]).toBe(0.4);
  save({ radioVolume: 0.5 });
  expect(announce).toHaveBeenCalledTimes(1);
  save({ liveEngineerCalloutLanguage: "de" });
  expect(announce).toHaveBeenCalledTimes(2);
  expect(greetings("de")).toContain(announce.mock.calls[1][0]);
  save({ language: "fr" });
  expect(announce).toHaveBeenCalledTimes(2);
  save({ radioRaceEngineerEnabled: false, liveEngineerCalloutLanguage: "en" });
  expect(announce).toHaveBeenCalledTimes(2);
});
