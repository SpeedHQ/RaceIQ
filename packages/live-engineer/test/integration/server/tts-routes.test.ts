import { afterEach, expect, spyOn, test } from "bun:test";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { urgentPhrases } from "@raceiq/live-engineer-core/live-engineer-renderer";
import { createLiveEngineerTtsEngine, type LiveEngineerTtsEngine } from "../../../server/tts-engine";
import { createLiveEngineerTtsRoutes } from "../../../server/tts-routes";

const fakeExecutable = join(import.meta.dir, "../../support/fake-pocket-tts.ts");
const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function harness(
  initial: { pocketTtsPath: string; liveEngineerCalloutLanguage?: "en" | "de"; endlessText?: string },
  timeouts: { firstChunkTimeoutMs?: number; stallTimeoutMs?: number } = {},
) {
  const dataDir = await mkdtemp(join(tmpdir(), "raceiq-tts-"));
  const settings = { ...initial };
  const installedVoice: { path: string | null } = { path: null };
  const engine: LiveEngineerTtsEngine = createLiveEngineerTtsEngine({
    loadSettings: () => settings,
    resolveInstalledVoice: () => installedVoice.path,
    resolveOnPath: () => null,
    buildCommand: (_executable, args) => [process.execPath, fakeExecutable, ...args, "--voice-log", join(dataDir, "voices.log"), "--request-log", join(dataDir, "requests.log"), ...(initial.endlessText ? ["--endless-text", initial.endlessText] : [])],
    startupTimeoutMs: 10_000,
    ...timeouts,
  });
  cleanups.push(() => engine.stop(), () => rm(dataDir, { recursive: true, force: true }));
  const app = createLiveEngineerTtsRoutes(engine);
  const get = () => app.fetch(new Request("http://localhost/api/live-engineer/tts"));
  const post = async (body: unknown) => app.fetch(new Request("http://localhost/api/live-engineer/tts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
  const serve = () => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch });
    cleanups.unshift(() => server.stop(true));
    return (text: string, signal?: AbortSignal) => fetch(`http://127.0.0.1:${server.port}/api/live-engineer/tts/stream`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
      signal,
    });
  };
  const requestLog = () => readFile(join(dataDir, "requests.log"), "utf8").catch(() => "");
  const logged = async (line: string) => {
    const deadline = Date.now() + 5_000;
    while (!(await requestLog()).split("\n").includes(line)) {
      if (Date.now() > deadline) throw new Error(`fake engine never logged ${line}`);
      await Bun.sleep(20); // the fake engine is a child process; only its log is observable
    }
  };
  return { settings, installedVoice, dataDir, get, post, serve, logged };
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

test("streams the first audio before synthesis ends and ends cleanly when it completes", async () => {
  const h = await harness({ pocketTtsPath: fakeExecutable });
  const response = await h.serve()("stream:slow");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("audio/wav");
  expect(response.headers.get("cache-control")).toBe("no-store");
  const reader = response.body!.getReader();
  const startedAt = Date.now();
  const first = (await reader.read()).value!;
  expect(String.fromCharCode(...first.subarray(0, 4))).toBe("RIFF");
  expect(Date.now() - startedAt).toBeLessThan(250);
  let rest = 0;
  for (let next = await reader.read(); !next.done; next = await reader.read()) rest += next.value.length;
  expect(rest).toBeGreaterThan(0);
  expect(Date.now() - startedAt).toBeGreaterThanOrEqual(350);
});

test("speaking a sentence contacts only this computer", async () => {
  const h = await harness({ pocketTtsPath: fakeExecutable });
  const speak = h.serve();
  const requests = spyOn(globalThis, "fetch");
  try {
    expect((await (await speak("stream:slow")).arrayBuffer()).byteLength).toBeGreaterThan(46);
    const hosts = requests.mock.calls.map(([input]) => new URL(input instanceof Request ? input.url : String(input)).hostname);
    expect(hosts.length).toBeGreaterThan(1);
    expect(new Set(hosts)).toEqual(new Set(["127.0.0.1"]));
  } finally {
    requests.mockRestore();
  }
});

test("a client disconnect cancels synthesis in the engine", async () => {
  const h = await harness({ pocketTtsPath: fakeExecutable });
  const abort = new AbortController();
  const response = await h.serve()("stream:endless", abort.signal);
  await response.body!.getReader().read();
  abort.abort();
  await h.logged("cancelled stream:endless");
});

test("a callout errors the chat stream and refuses new ones until it finishes", async () => {
  const h = await harness({ pocketTtsPath: fakeExecutable });
  const stream = h.serve();
  const chat = await stream("stream:endless");
  const body = chat.arrayBuffer().then(() => "clean", () => "error");
  let finished = false;
  const callout = h.post({ text: "stream:slow" }).then((response) => { finished = true; return response; });
  expect(await body).toBe("error");
  await h.logged("stream:slow");
  const refused = await stream("stream:slow");
  expect(finished).toBe(false);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toEqual({ error: "preempted" });
  expect((await callout).status).toBe(200);
  await h.logged("cancelled stream:endless");
  const retried = await stream("stream:slow");
  expect(retried.status).toBe(200);
  await retried.body!.cancel();
});

test("a cached callout leaves the chat stream running", async () => {
  const h = await harness({ pocketTtsPath: fakeExecutable });
  await h.post({ text: "Box." });
  const chat = await h.serve()("stream:slow");
  expect((await h.post({ text: "Box." })).status).toBe(200);
  expect((await chat.arrayBuffer()).byteLength).toBeGreaterThan(46);
});

test("a newer chat stream replaces the active one", async () => {
  const h = await harness({ pocketTtsPath: fakeExecutable });
  const stream = h.serve();
  const first = await stream("stream:endless");
  const body = first.arrayBuffer().then(() => "clean", () => "error");
  const second = await stream("stream:slow");
  expect(await body).toBe("error");
  expect((await second.arrayBuffer()).byteLength).toBeGreaterThan(46);
});

test("an engine crash mid-stream errors the body", async () => {
  const h = await harness({ pocketTtsPath: fakeExecutable });
  const response = await h.serve()("stream:crash");
  expect(response.status).toBe(200);
  await expect(response.arrayBuffer()).rejects.toThrow();
});

test("an engine that sends no audio times out with 503", async () => {
  const h = await harness({ pocketTtsPath: fakeExecutable }, { firstChunkTimeoutMs: 200 });
  const response = await h.serve()("stream:silent");
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "unavailable", reason: "start-failed" });
});

test("a stall mid-stream errors the body, while a long steady stream does not time out", async () => {
  const h = await harness({ pocketTtsPath: fakeExecutable }, { firstChunkTimeoutMs: 2_000, stallTimeoutMs: 750 });
  const stream = h.serve();
  expect((await (await stream("stream:steady")).arrayBuffer()).byteLength).toBeGreaterThan(46);
  const stalled = await stream("stream:stall");
  await expect(stalled.arrayBuffer()).rejects.toThrow();
});

test("prewarming yields to chat speech and resumes afterwards", async () => {
  const pinned = urgentPhrases("en")[0]!;
  const h = await harness({ pocketTtsPath: fakeExecutable, endlessText: pinned });
  const abort = new AbortController();
  await h.post({ text: "Box." });
  await h.logged(pinned);
  const chat = await h.serve()("stream:endless", abort.signal);
  await h.logged(`cancelled ${pinned}`);
  await chat.body!.getReader().read();
  abort.abort();
  const deadline = Date.now() + 5_000;
  while ((await readFile(join(h.dataDir, "requests.log"), "utf8")).split("\n").filter((line) => line === pinned).length < 2) {
    if (Date.now() > deadline) throw new Error("prewarm did not resume");
    await Bun.sleep(20);
  }
});
