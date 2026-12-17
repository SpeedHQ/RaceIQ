import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { unzipSync } from "fflate";
import { installPack, validatePack } from "@raceiq/live-engineer-core/audio-installation";
import { LIVE_ENGINEER_AUDIO_PACKAGE } from "@raceiq/live-engineer-core/audio-package";
import { buildPack, exportVoice } from "../src/voice-pack";

const temporaryDirectories: string[] = [];
afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function workspace() {
  const directory = mkdtempSync(join(tmpdir(), "raceiq-voice-pack-test-"));
  temporaryDirectories.push(directory);
  const source = join(directory, "voices");
  mkdirSync(source);
  const sample = new Uint8Array([1, 2, 3]);
  writeFileSync(join(source, "aussie-short.safetensors"), sample);
  const manifest = {
    packageVersion: LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion,
    engineVersion: LIVE_ENGINEER_AUDIO_PACKAGE.engineVersion,
    language: LIVE_ENGINEER_AUDIO_PACKAGE.language,
    defaultVoiceId: "aussie-short",
    voices: [{ voiceId: "aussie-short", displayName: "Aussie", path: "aussie-short.safetensors", sha256: sha(sample), bytes: sample.length }],
  };
  writeFileSync(join(source, "manifest.json"), JSON.stringify(manifest));
  return { directory, source, manifest };
}

test("builds the C3 archive and sidecar, and the archive installs into the served layout", async () => {
  const { directory, source } = workspace();
  const archive = join(directory, "pack.zip");
  await buildPack(source, archive);

  expect(Object.keys(unzipSync(readFileSync(archive))).sort()).toEqual(["live-engineer/voices/aussie-short.safetensors", "live-engineer/voices/manifest.json"]);
  const sidecar = JSON.parse(readFileSync(join(directory, "pack.json"), "utf8"));
  expect(sidecar).toEqual({ engineVersion: 1, packageVersion: LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion, language: "en", sha256: sha(readFileSync(archive)) });

  const installRoot = join(directory, "userdata", "voice-packs");
  await installPack(archive, installRoot, undefined, sidecar.sha256);
  expect([...readFileSync(join(installRoot, "live-engineer", "voices", "aussie-short.safetensors"))]).toEqual([1, 2, 3]);
});

test("refuses to build a source whose sample does not match the manifest", async () => {
  const { directory, source } = workspace();
  writeFileSync(join(source, "aussie-short.safetensors"), new Uint8Array([9, 9, 9]));
  await expect(buildPack(source, join(directory, "pack.zip"))).rejects.toThrow();
  expect(existsSync(join(directory, "pack.zip"))).toBe(false);
});

test("rejects incomplete replacement without changing existing installation", async () => {
  const { directory, source } = workspace();
  const installRoot = join(directory, "userdata", "voice-packs");
  const archive = join(directory, "pack.zip");
  await buildPack(source, archive);
  await installPack(archive, installRoot);
  const installed = join(installRoot, "live-engineer", "voices");

  writeFileSync(join(source, "aussie-short.safetensors"), new Uint8Array([4]));
  await expect(buildPack(source, join(directory, "bad.zip"))).rejects.toThrow();
  await expect(installPack(join(directory, "missing.zip"), installRoot)).rejects.toThrow();

  expect((await validatePack(installed)).voices).toHaveLength(1);
});

test("export runs pocket-tts export-voice and refreshes manifest sha256 and bytes", async () => {
  const { directory, source } = workspace();
  const commands: string[][] = [];
  const exported = new Uint8Array([5, 6, 7, 8]);
  await exportVoice(source, join(directory, "Aussie.flac"), "aussie-short", "Aussie", async (command) => {
    commands.push(command);
    writeFileSync(command[3]!, exported);
  });
  expect(commands[0]!.slice(0, 2)).toEqual(["pocket-tts", "export-voice"]);
  expect(commands[0]![3]).toBe(join(source, "aussie-short.safetensors"));
  const manifest = JSON.parse(readFileSync(join(source, "manifest.json"), "utf8"));
  expect(manifest.voices).toEqual([{ voiceId: "aussie-short", displayName: "Aussie", path: "aussie-short.safetensors", sha256: sha(exported), bytes: 4 }]);
  await validatePack(source);
});

test("export adds a new voice entry", async () => {
  const { directory, source } = workspace();
  await exportVoice(source, join(directory, "Other.flac"), "other", "Other", async (command) => writeFileSync(command[3]!, new Uint8Array([1])));
  const manifest = JSON.parse(readFileSync(join(source, "manifest.json"), "utf8"));
  expect(manifest.voices.map((voice: { voiceId: string }) => voice.voiceId)).toEqual(["aussie-short", "other"]);
});
