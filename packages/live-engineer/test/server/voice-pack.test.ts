import { createHash } from "node:crypto";
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import { LIVE_ENGINEER_AUDIO_PACKAGE, liveEngineerVoicePackageUrl } from "@raceiq/live-engineer-core/audio-package";
import { createLiveEngineerVoicePackService } from "../../server/voice-pack-service";
import { createLiveEngineerVoicePackRoutes } from "../../server/voice-pack-routes";
async function status(root: string) {
  return createLiveEngineerVoicePackService({ language: () => "en", root, broadcast: () => {} }).getStatus();
}

const directories: string[] = [];
const servers: { stop(force?: boolean): void }[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true);
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

function voiceEntry(bytes: Uint8Array, voiceId = "aussie-short") {
  return { voiceId, displayName: "Aussie", language: "en" as const, gender: "male" as const, path: `${voiceId}.safetensors`, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-pack-status-"));
  directories.push(directory);
  const root = join(directory, "userdata", "voice-packs", "live-engineer", "voices");
  const pack = join(root, "en");
  await mkdir(pack, { recursive: true });
  const bytes = new Uint8Array([1]);
  await writeFile(join(pack, "aussie-short.safetensors"), bytes);
  const manifest = { ...LIVE_ENGINEER_AUDIO_PACKAGE, language: "en", defaultVoiceId: "aussie-short", voices: [voiceEntry(bytes)] };
  return { root, pack, manifest };
}

test("missing pack requires download, matching complete pack becomes ready on recheck", async () => {
  const { root, pack, manifest } = await fixture();
  expect(await status(root)).toMatchObject({ state: "download-required", requiredVersion: LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion, requiredEngineVersion: LIVE_ENGINEER_AUDIO_PACKAGE.engineVersion, language: "en", installedVersion: null, downloadUrl: liveEngineerVoicePackageUrl("en") });
  await writeFile(join(pack, "manifest.json"), JSON.stringify(manifest));
  expect(await status(root)).toMatchObject({ state: "ready", installedVersion: manifest.packageVersion, installedEngineVersion: manifest.engineVersion });
});

test("compatible newer recording revision remains ready", async () => {
  const { root, pack, manifest } = await fixture();
  await writeFile(join(pack, "manifest.json"), JSON.stringify({ ...manifest, packageVersion: "3.2.0" }));
  expect(await status(root)).toMatchObject({ state: "ready", installedVersion: "3.2.0" });
});

for (const patch of [
  { packageVersion: "0.9.0" }, { packageVersion: "4.0.0" }, { packageVersion: undefined },
  { engineVersion: 0 }, { engineVersion: 2 }, { language: "fr" },
  { defaultVoiceId: "missing" }, { language: "de" }, { voices: [{ ...voiceEntry(new Uint8Array([1])), language: "de" }] }, { voices: [] },
  { voices: [{ ...voiceEntry(new Uint8Array([1])), path: "../outside.safetensors" }] },
  { voices: [{ ...voiceEntry(new Uint8Array([1])), bytes: 2 }] },
]) {
  test(`unsupported pack metadata requires update: ${JSON.stringify(patch)}`, async () => {
    const { root, pack, manifest } = await fixture();
    await writeFile(join(pack, "manifest.json"), JSON.stringify({ ...manifest, ...patch }));
    expect((await status(root)).state).toBe("update-required");
  });
}

test("corrupt manifest and missing referenced file require update rather than false readiness", async () => {
  const { root, pack, manifest } = await fixture();
  await writeFile(join(pack, "manifest.json"), "invalid json");
  expect((await status(root)).state).toBe("update-required");
  await writeFile(join(pack, "manifest.json"), JSON.stringify(manifest));
  await rm(join(pack, "aussie-short.safetensors"));
  expect((await status(root)).state).toBe("update-required");
});
test("automatic schedule gates each remote lookup and uses startup cadence without import timers", async () => {
  const { root } = await fixture();
  let featureEnabled = true;
  let automaticEnabled = false;
  let startupCallback = () => {};
  let intervalCallback = () => {};
  const delays: number[] = [];
  let fetched = 0;
  const fetchedSignal = Promise.withResolvers<void>();
  let terminalSignal = Promise.withResolvers<void>();
  const service = createLiveEngineerVoicePackService({ language: () => "en",
    root,
    isFeatureEnabled: () => featureEnabled,
    isAutomaticCheckEnabled: () => automaticEnabled,
    fetchImpl: async () => {
      fetched += 1;
      fetchedSignal.resolve();
      return Response.json([]);
    },
    now: () => new Date("2026-10-22T12:00:00.000Z"),
    broadcast: () => terminalSignal.resolve(),
    timers: {
      setTimeout(callback, delay) { startupCallback = callback; delays.push(delay); return { unref() {} } as unknown as ReturnType<typeof setTimeout>; },
      setInterval(callback, delay) { intervalCallback = callback; delays.push(delay); return { unref() {} } as unknown as ReturnType<typeof setInterval>; },
      clearTimeout() {},
      clearInterval() {},
    },
  });
  const stop = service.startAutomaticChecks();
  startupCallback();
  await Promise.resolve();
  expect(fetched).toBe(0);
  featureEnabled = false;
  automaticEnabled = true;
  startupCallback();
  await Promise.resolve();
  expect(fetched).toBe(0);
  featureEnabled = true;
  startupCallback();
  await fetchedSignal.promise;
  await terminalSignal.promise;
  expect(await service.getStatus()).toMatchObject({ lastChecked: "2026-10-22T12:00:00.000Z" });
  automaticEnabled = false;
  intervalCallback();
  expect(fetched).toBe(1);
  automaticEnabled = true;
  terminalSignal = Promise.withResolvers<void>();
  intervalCallback();
  await terminalSignal.promise;
  expect(fetched).toBe(2);
  featureEnabled = false;
  intervalCallback();
  expect(fetched).toBe(2);
  stop();
  featureEnabled = true;
  startupCallback();
  intervalCallback();
  expect(fetched).toBe(2);
  expect(delays).toEqual([10_000, 4 * 60 * 60 * 1000]);
});

test("real HTTP release mirror discovers and atomically installs compatible package", async () => {
  const { root, pack } = await fixture();
  const version = "3.2.0";
  const entries = {
    "live-engineer/voices/manifest.json": new TextEncoder().encode(JSON.stringify({
      ...LIVE_ENGINEER_AUDIO_PACKAGE,
      language: "en",
      packageVersion: version,
      defaultVoiceId: "aussie-short",
      voices: [voiceEntry(new Uint8Array([2]))],
    })),
    "live-engineer/voices/aussie-short.safetensors": new Uint8Array([2]),
  };
  const archive = zipSync(entries);
  const digest = createHash("sha256").update(archive).digest("hex");
  const tag = `voice-packs-v${version}`;
  const metadata = { ...LIVE_ENGINEER_AUDIO_PACKAGE, language: "en", packageVersion: version, sha256: digest };
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const downloadStarted = started.promise;
  const downloadGate = gate.promise;
  const mirror = Bun.serve({ port: 0, async fetch(request) {
    const target = new URL(request.url).searchParams.get("target") ?? "";
    if (target.endsWith("/releases/latest")) return new Response(null, { status: 302, headers: { location: `https://github.com/SpeedHQ/raceiq-voices/releases/tag/${tag}` } });
    if (target.endsWith(".json")) return Response.json(metadata);
    if (target.endsWith(".zip")) {
      started.resolve();
      await downloadGate;
      return new Response(archive);
    }
    return new Response("not found", { status: 404 });
  } });
  servers.push(mirror);
  const mirrorUrl = `http://127.0.0.1:${mirror.port}/?target=`;
  const service = createLiveEngineerVoicePackService({ language: () => "en",
    root,
    broadcast: () => {},
    isFeatureEnabled: () => true,
    isAutomaticCheckEnabled: () => true,
    fetchImpl: (input, init) => fetch(`${mirrorUrl}${encodeURIComponent(String(input))}`, init),
    now: () => new Date("2026-10-22T12:00:00.000Z"),
  });
  const routes = createLiveEngineerVoicePackRoutes(service);
  const api = Bun.serve({ port: 0, fetch: routes.fetch });
  servers.push(api);
  const apiUrl = `http://127.0.0.1:${api.port}/api/live-engineer/voice-pack`;
  const checked = await fetch(`${apiUrl}/check`, { method: "POST" });
  expect(checked.status).toBe(200);
  expect(await checked.json()).toMatchObject({ latestVersion: version, updateAvailable: true, updateError: null });
  const installRequest = fetch(`${apiUrl}/install`, { method: "POST" });
  await downloadStarted;
  const duplicateInstall = await fetch(`${apiUrl}/install`, { method: "POST" });
  expect(duplicateInstall.status).toBe(409);
  gate.resolve();
  const installed = await installRequest;
  expect(installed.status).toBe(200);
  expect(await installed.json()).toMatchObject({ state: "ready", installedVersion: version, installing: false });
  expect(await status(root)).toMatchObject({ state: "ready", installedVersion: version });
  await writeFile(join(pack, "aussie-short.safetensors"), new Uint8Array([9]));
  expect(await (await fetch(apiUrl)).json()).toMatchObject({ state: "update-required", installedVersion: version });
  const repair = await fetch(`${apiUrl}/install`, { method: "POST" });
  expect(await repair.json()).toMatchObject({ state: "ready", installedVersion: version });
  expect([...await readFile(join(pack, "aussie-short.safetensors"))]).toEqual([2]);
  const manifest = JSON.parse(await readFile(join(pack, "manifest.json"), "utf8"));
  await writeFile(join(pack, "manifest.json"), JSON.stringify({ ...manifest, packageVersion: "3.9.0" }));
  expect(await (await fetch(apiUrl)).json()).toMatchObject({ state: "ready", installedVersion: "3.9.0", updateAvailable: false });
  const unchanged = await fetch(`${apiUrl}/install`, { method: "POST" });
  expect(await unchanged.json()).toMatchObject({ state: "ready", installedVersion: "3.9.0" });
  await writeFile(join(pack, "manifest.json"), JSON.stringify({ ...manifest, packageVersion: "3.9.0", defaultVoiceId: "missing" }));
  expect(await (await fetch(apiUrl)).json()).toMatchObject({
    state: "update-required", installedVersion: "3.9.0", latestVersion: version, updateAvailable: true,
  });
  const repaired = await fetch(`${apiUrl}/install`, { method: "POST" });
  expect(repaired.status).toBe(200);
  expect(await repaired.json()).toMatchObject({ state: "ready", installedVersion: version, installing: false });
});

test("fallback install is refused when no sidecar SHA-256 can be fetched", async () => {
  const { root } = await fixture();
  const requested: string[] = [];
  const service = createLiveEngineerVoicePackService({ language: () => "en",
    root,
    isFeatureEnabled: () => true,
    broadcast: () => {},
    fetchImpl: async (input) => {
      requested.push(String(input));
      return new Response("not found", { status: 404 });
    },
  });
  await expect(service.install()).rejects.toThrow();
  expect(requested).toEqual([liveEngineerVoicePackageUrl("en").replace(/\.zip$/, ".json")]);
  expect((await service.getStatus()).state).toBe("download-required");
});

test("default voice path resolves only for a verified ready pack", async () => {
  const { root, pack, manifest } = await fixture();
  const service = createLiveEngineerVoicePackService({ language: () => "en", root, broadcast: () => {} });
  expect(service.defaultVoicePath("en")).toBeNull();
  await writeFile(join(pack, "manifest.json"), JSON.stringify(manifest));
  expect(service.defaultVoicePath("en")).toBe(join(pack, "aussie-short.safetensors"));
  await writeFile(join(pack, "aussie-short.safetensors"), new Uint8Array([7]));
  expect(service.defaultVoicePath("en")).toBeNull();
});

async function writeGerman(root: string) {
  const german = join(root, "de");
  await mkdir(german, { recursive: true });
  const bytes = new Uint8Array([5, 6, 7]);
  await writeFile(join(german, "de-lena.safetensors"), bytes);
  await writeFile(join(german, "de-jonas.safetensors"), bytes);
  const entry = (voiceId: string, gender: "female" | "male") => ({ voiceId, displayName: voiceId, language: "de" as const, gender, path: `${voiceId}.safetensors`, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, attribution: "test" });
  await writeFile(join(german, "manifest.json"), JSON.stringify({ ...LIVE_ENGINEER_AUDIO_PACKAGE, language: "de", defaultVoiceId: "de-jonas", voices: [entry("de-lena", "female"), entry("de-jonas", "male")] }));
  return german;
}

test("pack voices are listed per language with gender and default", async () => {
  const { root, pack, manifest } = await fixture();
  await writeFile(join(pack, "manifest.json"), JSON.stringify(manifest));
  const german = await writeGerman(root);
  const service = createLiveEngineerVoicePackService({ root, broadcast: () => {} });
  expect(service.packVoices("de").map(({ voiceId, language, gender, isDefault }) => ({ voiceId, language, gender, isDefault }))).toEqual([
    { voiceId: "de-lena", language: "de", gender: "female", isDefault: false },
    { voiceId: "de-jonas", language: "de", gender: "male", isDefault: true },
  ]);
  expect(service.packVoices("en").map((voice) => voice.voiceId)).toEqual(["aussie-short"]);
  expect(service.defaultVoicePath("de")).toBe(join(german, "de-jonas.safetensors"));
  expect(service.defaultVoicePath("fr")).toBeNull();
  expect(service.packVoices("fr")).toEqual([]);
});

test("status follows the resolved callout language and a wrong-language manifest is not ready", async () => {
  const { root } = await fixture();
  const german = await writeGerman(root);
  let language: "en" | "de" = "de";
  const service = createLiveEngineerVoicePackService({ language: () => language, root, broadcast: () => {} });
  expect(await service.getStatus()).toMatchObject({ state: "ready", language: "de", downloadUrl: liveEngineerVoicePackageUrl("de") });
  language = "en";
  expect(await service.getStatus()).toMatchObject({ state: "download-required", language: "en" });
  const manifest = await readFile(join(german, "manifest.json"), "utf8");
  await mkdir(join(root, "fr"));
  await writeFile(join(root, "fr", "manifest.json"), manifest);
  const french = createLiveEngineerVoicePackService({ language: () => "fr", root, broadcast: () => {} });
  expect((await french.getStatus()).state).toBe("update-required");
});

test("a v2 top-level English install is treated as not installed", async () => {
  const { root, manifest } = await fixture();
  const bytes = new Uint8Array([1]);
  await writeFile(join(root, "aussie-short.safetensors"), bytes);
  await writeFile(join(root, "manifest.json"), JSON.stringify({ ...manifest, defaultVoiceIds: { en: "aussie-short" } }));
  await rm(join(root, "en"), { recursive: true });
  const service = createLiveEngineerVoicePackService({ language: () => "en", root, broadcast: () => {} });
  expect((await service.getStatus()).state).toBe("download-required");
  expect(service.packVoices("en")).toEqual([]);
  expect(service.defaultVoicePath("en")).toBeNull();
});
