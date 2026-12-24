import { afterEach, expect, test } from "bun:test";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { urgentPhrases } from "@raceiq/live-engineer-core/live-engineer-renderer";
import { createLiveEngineerTtsEngine, type LiveEngineerTtsEngine } from "../../server/tts-engine";
import { createLiveEngineerTtsRoutes } from "../../server/tts-routes";

const fakeExecutable = join(import.meta.dir, "fake-pocket-tts.ts");
const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function harness(initial: { pocketTtsPath: string; liveEngineerCalloutLanguage?: "en" | "de" }) {
  const dataDir = await mkdtemp(join(tmpdir(), "raceiq-tts-"));
  const settings = { ...initial };
  const installedVoice: { path: string | null } = { path: null };
  const engine: LiveEngineerTtsEngine = createLiveEngineerTtsEngine({
    loadSettings: () => settings,
    resolveInstalledVoice: () => installedVoice.path,
    resolveOnPath: () => null,
    buildCommand: (_executable, args) => [process.execPath, fakeExecutable, ...args, "--voice-log", join(dataDir, "voices.log"), "--request-log", join(dataDir, "requests.log")],
    startupTimeoutMs: 10_000,
  });
  cleanups.push(() => engine.stop(), () => rm(dataDir, { recursive: true, force: true }));
  const app = createLiveEngineerTtsRoutes(engine);
  const get = () => app.fetch(new Request("http://localhost/api/live-engineer/tts"));
  const post = (body: unknown) => app.fetch(new Request("http://localhost/api/live-engineer/tts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
  return { settings, installedVoice, dataDir, get, post };
}

test("live mode starts lazily and returns engine WAV and omits --default-voice without an installed pack", async () => {
  const h = await harness({ pocketTtsPath: fakeExecutable });
  expect(await (await h.get()).json()).toEqual({ state: "starting" });
  const response = await h.post({ text: "Box this lap." });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("audio/wav");
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe("RIFF");
  expect(await (await h.get()).json()).toEqual({ state: "ready" });
});

test("a repeated line replays the first take until the voice changes", async () => {
  const h = await harness({ pocketTtsPath: fakeExecutable });
  const first = new Uint8Array(await (await h.post({ text: "Box this lap." })).arrayBuffer());
  const second = new Uint8Array(await (await h.post({ text: "Box this lap." })).arrayBuffer());
  expect(second).toEqual(first);
  h.installedVoice.path = join(h.dataDir, "pack-voice.safetensors");
  expect((await h.post({ text: "Box this lap." })).status).toBe(200);
  const requested = (await readFile(join(h.dataDir, "requests.log"), "utf8")).trim().split("\n").filter((line) => line === "Box this lap.");
  expect(requested).toEqual(["Box this lap.", "Box this lap."]);
});

test("spotter and hazard phrases are prepared once, in the callout language, and served without a new request", async () => {
  const h = await harness({ pocketTtsPath: fakeExecutable, liveEngineerCalloutLanguage: "de" });
  await h.post({ text: "Box this lap." });
  const prepared = urgentPhrases("de");
  const requestLog = join(h.dataDir, "requests.log");
  const requests = async () => (await readFile(requestLog, "utf8")).trim().split("\n");
  const requestsSeen = new Set<string>();
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && !prepared.every((phrase) => requestsSeen.has(phrase))) {
    for (const line of await requests()) requestsSeen.add(line);
    await Bun.sleep(25); // prewarm runs in a child process; only its request log is observable
  }
  expect(prepared.every((phrase) => requestsSeen.has(phrase))).toBe(true);
  const before = (await requests()).length;
  for (const phrase of prepared) expect((await h.post({ text: phrase })).status).toBe(200);
  expect((await requests()).length).toBe(before);
});

test("invalid bodies are rejected", async () => {
  const h = await harness({ pocketTtsPath: fakeExecutable });
  expect((await h.post({ text: "" })).status).toBe(400);
  expect((await h.post({ text: "x".repeat(501) })).status).toBe(400);
});

test("missing executable yields 503 executable-missing", async () => {
  const h = await harness({ pocketTtsPath: join(tmpdir(), "no-such-pocket-tts") });
  const response = await h.post({ text: "Box." });
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "unavailable", reason: "executable-missing" });
  const status = await (await h.get()).json() as { state: string; reason?: string };
  expect(status).toMatchObject({ state: "unavailable", reason: "executable-missing" });
});

test("an executable installed after a missing check is picked up without changing settings", async () => {
  const h = await harness({ pocketTtsPath: "" });
  h.settings.pocketTtsPath = join(h.dataDir, "pocket-tts.ts");
  expect(await (await h.get()).json()).toMatchObject({ state: "unavailable", reason: "executable-missing" });
  await copyFile(fakeExecutable, h.settings.pocketTtsPath);
  expect(await (await h.get()).json()).toEqual({ state: "starting" });
  expect((await h.post({ text: "Back." })).status).toBe(200);
});

test("uses the embedded voice until a pack voice is installed, then restarts with it", async () => {
  const h = await harness({ pocketTtsPath: fakeExecutable });
  const log = join(h.dataDir, "voices.log");
  const packVoice = join(h.dataDir, "pack-voice.safetensors");
  expect((await h.post({ text: "One." })).status).toBe(200);
  h.installedVoice.path = packVoice;
  expect((await h.post({ text: "Two." })).status).toBe(200);
  h.installedVoice.path = null;
  expect((await h.post({ text: "Three." })).status).toBe(200);
  expect((await readFile(log, "utf8")).trim().split("\n")).toEqual(["stock", packVoice, "stock"]);
});

test("the callout language reaches serve and a change restarts the session with fresh caches", async () => {
  const h = await harness({ pocketTtsPath: fakeExecutable });
  const log = join(h.dataDir, "voices.log");
  await h.post({ text: "Box this lap." });
  h.settings.liveEngineerCalloutLanguage = "de";
  expect((await h.post({ text: "Box this lap." })).status).toBe(200);
  const requested = (await readFile(join(h.dataDir, "requests.log"), "utf8")).trim().split("\n").filter((line) => line === "Box this lap.");
  expect(requested).toEqual(["Box this lap.", "Box this lap."]);
  expect((await readFile(`${log}.languages`, "utf8")).trim().split("\n")).toEqual(["english", "german"]);
  expect((await readFile(log, "utf8")).trim().split("\n")).toEqual(["stock", "stock"]);
});

test("an installed voice sample reaches serve as --default-voice and no sample omits it", async () => {
  const h = await harness({ pocketTtsPath: fakeExecutable, liveEngineerCalloutLanguage: "de" });
  const log = join(h.dataDir, "voices.log");
  const sample = join(h.dataDir, "de-lena.safetensors");
  await h.post({ text: "Eins." });
  h.installedVoice.path = sample;
  await h.post({ text: "Zwei." });
  h.installedVoice.path = null;
  await h.post({ text: "Drei." });
  expect((await readFile(log, "utf8")).trim().split("\n")).toEqual(["stock", sample, "stock"]);
});
