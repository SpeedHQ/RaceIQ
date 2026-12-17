import { afterEach, expect, test } from "bun:test";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLiveEngineerTtsEngine, type LiveEngineerTtsEngine } from "../../server/tts-engine";
import { createLiveEngineerTtsRoutes } from "../../server/tts-routes";

const fakeExecutable = join(import.meta.dir, "fake-pocket-tts.ts");
const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function harness(initial: { raceEngineerVoice: "clips" | "live-tts"; pocketTtsPath: string }) {
  const dataDir = await mkdtemp(join(tmpdir(), "raceiq-tts-"));
  const settings = { ...initial };
  const engine: LiveEngineerTtsEngine = createLiveEngineerTtsEngine({
    loadSettings: () => settings,
    dataDir,
    resolveOnPath: () => null,
    buildCommand: (_executable, args) => [process.execPath, fakeExecutable, ...args],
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
  return { settings, dataDir, get, post };
}

test("clips mode reports disabled and rejects synthesis without starting anything", async () => {
  const h = await harness({ raceEngineerVoice: "clips", pocketTtsPath: fakeExecutable });
  expect(await (await h.get()).json()).toEqual({ state: "disabled" });
  const response = await h.post({ text: "Box this lap." });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "disabled" });
});

test("live mode starts lazily and returns engine WAV with the reference voice materialised", async () => {
  const h = await harness({ raceEngineerVoice: "live-tts", pocketTtsPath: fakeExecutable });
  expect(await (await h.get()).json()).toEqual({ state: "starting" });
  const response = await h.post({ text: "Box this lap." });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("audio/wav");
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe("RIFF");
  expect(await (await h.get()).json()).toEqual({ state: "ready" });
  expect((await readFile(join(h.dataDir, "live-engineer", "tts", "aussie-short.safetensors"))).length).toBeGreaterThan(0);
});

test("invalid bodies are rejected", async () => {
  const h = await harness({ raceEngineerVoice: "live-tts", pocketTtsPath: fakeExecutable });
  expect((await h.post({ text: "" })).status).toBe(400);
  expect((await h.post({ text: "x".repeat(501) })).status).toBe(400);
});

test("missing executable yields 503 executable-missing", async () => {
  const h = await harness({ raceEngineerVoice: "live-tts", pocketTtsPath: join(tmpdir(), "no-such-pocket-tts") });
  const response = await h.post({ text: "Box." });
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "unavailable", reason: "executable-missing" });
  const status = await (await h.get()).json() as { state: string; reason?: string };
  expect(status).toMatchObject({ state: "unavailable", reason: "executable-missing" });
});

test("an executable installed after a missing check is picked up without changing settings", async () => {
  const h = await harness({ raceEngineerVoice: "live-tts", pocketTtsPath: "" });
  h.settings.pocketTtsPath = join(h.dataDir, "pocket-tts.ts");
  expect(await (await h.get()).json()).toMatchObject({ state: "unavailable", reason: "executable-missing" });
  await copyFile(fakeExecutable, h.settings.pocketTtsPath);
  expect(await (await h.get()).json()).toEqual({ state: "starting" });
  expect((await h.post({ text: "Back." })).status).toBe(200);
});

test("switching to clips stops the engine and the next live request restarts it", async () => {
  const h = await harness({ raceEngineerVoice: "live-tts", pocketTtsPath: fakeExecutable });
  expect((await h.post({ text: "One." })).status).toBe(200);
  h.settings.raceEngineerVoice = "clips";
  expect(await (await h.get()).json()).toEqual({ state: "disabled" });
  expect((await h.post({ text: "Two." })).status).toBe(409);
  h.settings.raceEngineerVoice = "live-tts";
  expect((await h.post({ text: "Three." })).status).toBe(200);
});
