import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { installPack, validatePack } from "@raceiq/live-engineer-core/audio-installation";
import { LIVE_ENGINEER_AUDIO_PACKAGE, isSupportedLiveEngineerVoicePackage } from "@raceiq/live-engineer-core/audio-package";

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
function zip(entries: Record<string, Uint8Array | string>): Promise<Uint8Array> {
  return new Bun.Archive(entries, { format: "zip" }).bytes();
}
function fixture(): string {
  const directory = mkdtempSync(join(tmpdir(), "raceiq-audio-installation-"));
  directories.push(directory);
  return directory;
}
const SAMPLE = new Uint8Array([1, 2, 3]);
async function archive(directory: string, packageVersion = LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion, overrides: Record<string, unknown> = {}, language = "en", voiceId = "aussie-short"): Promise<string> {
  const manifest = { ...LIVE_ENGINEER_AUDIO_PACKAGE, packageVersion, language, defaultVoiceId: voiceId, ...overrides,
    voices: [{ voiceId, displayName: "Aussie", language, gender: "male", path: `${voiceId}.safetensors`, sha256: createHash("sha256").update(SAMPLE).digest("hex"), bytes: SAMPLE.length }] };
  const file = join(directory, `pack-${language}.zip`);
  writeFileSync(file, await zip({ "live-engineer/voices/manifest.json": JSON.stringify(manifest),
    [`live-engineer/voices/${voiceId}.safetensors`]: SAMPLE }));
  return file;
}

test("accepts compatible newer revisions but enforces explicitly selected revision and archive digest", async () => {
  const directory = fixture(), installRoot = join(directory, "voice-packs"), selected = "3.0.1";
  const zip = await archive(directory, selected), digest = createHash("sha256").update(readFileSync(zip)).digest("hex");
  await installPack(zip, "en", installRoot, selected, digest);
  const root = join(installRoot, "live-engineer", "voices", "en");
  expect((await validatePack(root, "en")).packageVersion).toBe(selected);
  expect(isSupportedLiveEngineerVoicePackage({ ...LIVE_ENGINEER_AUDIO_PACKAGE, language: "en", packageVersion: selected }, "en")).toBe(true);
  await expect(installPack(zip, "en", installRoot, LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion)).rejects.toThrow();
  await expect(installPack(zip, "en", installRoot, selected, "0".repeat(64))).rejects.toThrow();
  expect(readFileSync(join(root, "aussie-short.safetensors"))).toEqual(Buffer.from([1, 2, 3]));
});

test("rejects unsupported identities and corrupt samples without replacing prior installation", async () => {
  const directory = fixture(), installRoot = join(directory, "voice-packs"), original = await archive(directory);
  await installPack(original, "en", installRoot);
  const installed = join(installRoot, "live-engineer", "voices", "en", "aussie-short.safetensors");
  for (const [version, overrides] of [["2.9.9", {}], ["bad", {}], [LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion, { engineVersion: 2 }], [LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion, { language: "fr" }], [LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion, { language: "xx" }], [LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion, { defaultVoiceId: "missing" }]] as const) {
    const candidate = await archive(directory, version, overrides);
    await expect(installPack(candidate, "en", installRoot)).rejects.toThrow();
    expect(readFileSync(installed)).toEqual(Buffer.from([1, 2, 3]));
  }
  const corrupt = await archive(directory);
  const files = Object.fromEntries(await Promise.all([...(await new Bun.Archive(readFileSync(corrupt), { format: "zip" }).files()).entries()].map(async ([name, file]) => [name, await file.bytes()] as const)));
  files["live-engineer/voices/aussie-short.safetensors"]![0] ^= 0xff;
  writeFileSync(corrupt, await zip(files));
  await expect(installPack(corrupt, "en", installRoot)).rejects.toThrow();
  expect(readFileSync(installed)).toEqual(Buffer.from([1, 2, 3]));
});

test("installing removes a legacy clip pack", async () => {
  const directory = fixture(), installRoot = join(directory, "voice-packs");
  const legacy = join(installRoot, "live-engineer", "qwen-v3");
  mkdirSync(legacy, { recursive: true });
  writeFileSync(join(legacy, "manifest.json"), "{}");
  await installPack(await archive(directory), "en", installRoot);
  expect(existsSync(legacy)).toBe(false);
});

test("rejects archive traversal and entries outside the pack directory", async () => {
  const directory = fixture(), installRoot = join(directory, "voice-packs");
  const traversal = join(directory, "traversal.zip");
  writeFileSync(traversal, await zip({ "../escape": "no" }));
  await expect(installPack(traversal, "en", installRoot)).rejects.toThrow();
  const duplicate = join(directory, "duplicate.zip");
  writeFileSync(duplicate, await zip({ "live-engineer/voices/manifest.json": "{}", "other/file": SAMPLE }));
  await expect(installPack(duplicate, "en", installRoot)).rejects.toThrow();
  expect(existsSync(join(directory, "escape"))).toBe(false);
});

test("rejects oversized declared extraction before publishing files", async () => {
  const directory = fixture(), installRoot = join(directory, "voice-packs");
  const file = join(directory, "oversized.zip");
  const bytes = await zip({ "large.safetensors": new Uint8Array([1]) });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 0; offset + 28 < bytes.length; offset++) {
    const signature = view.getUint32(offset, true);
    if (signature === 0x04034b50) view.setUint32(offset + 22, 600 * 1024 * 1024, true);
    if (signature === 0x02014b50) view.setUint32(offset + 24, 600 * 1024 * 1024, true);
  }
  writeFileSync(file, bytes);
  await expect(installPack(file, "en", installRoot)).rejects.toThrow();
  expect(existsSync(join(installRoot, "live-engineer"))).toBe(false);
});

test("installing one language leaves other languages untouched and rejects a wrong-language archive", async () => {
  const directory = fixture(), installRoot = join(directory, "voice-packs");
  await installPack(await archive(directory), "en", installRoot);
  const english = join(installRoot, "live-engineer", "voices", "en", "aussie-short.safetensors");
  await installPack(await archive(directory, undefined, {}, "de", "de-jonas"), "de", installRoot);
  expect(readFileSync(join(installRoot, "live-engineer", "voices", "de", "de-jonas.safetensors"))).toEqual(Buffer.from([1, 2, 3]));
  expect(readFileSync(english)).toEqual(Buffer.from([1, 2, 3]));
  await expect(installPack(await archive(directory, undefined, {}, "fr", "fr-camille"), "de", installRoot)).rejects.toThrow();
  expect(existsSync(join(installRoot, "live-engineer", "voices", "fr"))).toBe(false);
  expect(existsSync(english)).toBe(true);
});
