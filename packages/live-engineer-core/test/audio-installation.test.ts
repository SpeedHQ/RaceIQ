import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { installPack, validatePack } from "@raceiq/live-engineer-core/audio-installation";
import { LIVE_ENGINEER_AUDIO_PACKAGE, isSupportedLiveEngineerVoicePackage } from "@raceiq/live-engineer-core/audio-package";

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
function fixture(): string {
  const directory = mkdtempSync(join(tmpdir(), "raceiq-audio-installation-"));
  directories.push(directory);
  return directory;
}
const SAMPLE = new Uint8Array([1, 2, 3]);
function archive(directory: string, packageVersion = LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion, overrides: Record<string, unknown> = {}): string {
  const manifest = { ...LIVE_ENGINEER_AUDIO_PACKAGE, packageVersion, defaultVoiceId: "aussie-short", ...overrides,
    voices: [{ voiceId: "aussie-short", displayName: "Aussie", path: "aussie-short.safetensors", sha256: createHash("sha256").update(SAMPLE).digest("hex"), bytes: SAMPLE.length }] };
  const file = join(directory, "pack.zip");
  writeFileSync(file, zipSync({ "live-engineer/voices/manifest.json": strToU8(JSON.stringify(manifest)),
    "live-engineer/voices/aussie-short.safetensors": SAMPLE }));
  return file;
}

test("accepts compatible newer revisions but enforces explicitly selected revision and archive digest", async () => {
  const directory = fixture(), installRoot = join(directory, "voice-packs"), selected = "2.0.1";
  const zip = archive(directory, selected), digest = createHash("sha256").update(readFileSync(zip)).digest("hex");
  await installPack(zip, installRoot, selected, digest);
  const root = join(installRoot, "live-engineer", "voices");
  expect((await validatePack(root)).packageVersion).toBe(selected);
  expect(isSupportedLiveEngineerVoicePackage({ ...LIVE_ENGINEER_AUDIO_PACKAGE, packageVersion: selected })).toBe(true);
  await expect(installPack(zip, installRoot, LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion)).rejects.toThrow();
  await expect(installPack(zip, installRoot, selected, "0".repeat(64))).rejects.toThrow();
  expect(readFileSync(join(root, "aussie-short.safetensors"))).toEqual(Buffer.from([1, 2, 3]));
});

test("rejects unsupported identities and corrupt samples without replacing prior installation", async () => {
  const directory = fixture(), installRoot = join(directory, "voice-packs"), original = archive(directory);
  await installPack(original, installRoot);
  const installed = join(installRoot, "live-engineer", "voices", "aussie-short.safetensors");
  for (const [version, overrides] of [["1.9.9", {}], ["bad", {}], [LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion, { engineVersion: 2 }], [LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion, { language: "fr" }], [LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion, { defaultVoiceId: "missing" }]] as const) {
    const candidate = archive(directory, version, overrides);
    await expect(installPack(candidate, installRoot)).rejects.toThrow();
    expect(readFileSync(installed)).toEqual(Buffer.from([1, 2, 3]));
  }
  const corrupt = archive(directory);
  const files = unzipSync(readFileSync(corrupt));
  files["live-engineer/voices/aussie-short.safetensors"]![0] ^= 0xff;
  writeFileSync(corrupt, zipSync(files));
  await expect(installPack(corrupt, installRoot)).rejects.toThrow();
  expect(readFileSync(installed)).toEqual(Buffer.from([1, 2, 3]));
});

test("installing removes a legacy clip pack", async () => {
  const directory = fixture(), installRoot = join(directory, "voice-packs");
  const legacy = join(installRoot, "live-engineer", "qwen-v3");
  mkdirSync(legacy, { recursive: true });
  writeFileSync(join(legacy, "manifest.json"), "{}");
  await installPack(archive(directory), installRoot);
  expect(existsSync(legacy)).toBe(false);
});

test("rejects archive traversal and entries outside the pack directory", async () => {
  const directory = fixture(), installRoot = join(directory, "voice-packs");
  const traversal = join(directory, "traversal.zip");
  writeFileSync(traversal, zipSync({ "../escape": strToU8("no") }));
  await expect(installPack(traversal, installRoot)).rejects.toThrow();
  const duplicate = join(directory, "duplicate.zip");
  writeFileSync(duplicate, zipSync({ "live-engineer/voices/manifest.json": strToU8("{}"), "other/file": SAMPLE }));
  await expect(installPack(duplicate, installRoot)).rejects.toThrow();
  expect(existsSync(join(directory, "escape"))).toBe(false);
});

test("rejects oversized declared extraction before publishing files", async () => {
  const directory = fixture(), installRoot = join(directory, "voice-packs");
  const file = join(directory, "oversized.zip");
  const bytes = zipSync({ "large.safetensors": new Uint8Array([1]) });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 0; offset + 28 < bytes.length; offset++) {
    const signature = view.getUint32(offset, true);
    if (signature === 0x04034b50) view.setUint32(offset + 22, 600 * 1024 * 1024, true);
    if (signature === 0x02014b50) view.setUint32(offset + 24, 600 * 1024 * 1024, true);
  }
  writeFileSync(file, bytes);
  await expect(installPack(file, installRoot)).rejects.toThrow();
  expect(existsSync(join(installRoot, "live-engineer"))).toBe(false);
});
