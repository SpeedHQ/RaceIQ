import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { isCompatibleLiveEngineerVoicePackManifest, type LiveEngineerVoicePackManifest } from "./audio-package";
import type { LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { USER_VOICE_PACKS_DIR } from "@raceiq/shared/platform/runtime/data-paths";

const PACK_NAME = "live-engineer";
const PACK_DIR = "voices";
const LEGACY_CLIP_DIR = "qwen-v3";
const INSTALL_ROOT = USER_VOICE_PACKS_DIR;
const MANIFEST = "manifest.json";
const HEX_SHA256 = /^[a-f0-9]{64}$/;
const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024;
const MAX_FILES = 1_000;
const MAX_UNPACKED_BYTES = 512 * 1024 * 1024;

export const INSTALLED_VOICE_PACK_ROOT = join(INSTALL_ROOT, PACK_NAME, PACK_DIR);

const safePath = (value: unknown): value is string => typeof value === "string" && value.length > 0 && !value.includes("\\") && !value.includes(":") && !value.startsWith("/") && value.split("/").every((part) => part && part !== "." && part !== "..");
const inside = (root: string, file: string) => file.startsWith(root + sep);

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const block of createReadStream(file)) hash.update(block);
  return hash.digest("hex");
}

export const installedVoicePackRoot = (language: LiveEngineerCalloutLanguage, installRoot = INSTALL_ROOT) => join(installRoot, PACK_NAME, PACK_DIR, language);

export async function validatePack(root: string, language: LiveEngineerCalloutLanguage, expectedPackageVersion?: string): Promise<LiveEngineerVoicePackManifest> {
  const manifest: unknown = JSON.parse(await readFile(join(root, MANIFEST), "utf8"));
  if (!isCompatibleLiveEngineerVoicePackManifest(manifest, language)) throw new Error("Unsupported live-engineer voice package version or manifest");
  if (expectedPackageVersion !== undefined && manifest.packageVersion !== expectedPackageVersion) throw new Error("Unexpected live-engineer package revision");
  for (const voice of manifest.voices) {
    if (!safePath(voice.path)) throw new Error("Invalid live-engineer manifest entry");
    const file = resolve(root, voice.path);
    const details = await stat(file).catch(() => null);
    if (!inside(resolve(root), file) || !details?.isFile() || details.size !== voice.bytes || await hashFile(file) !== voice.sha256) throw new Error(`Missing or corrupt voice sample: ${voice.path}`);
  }
  return manifest;
}

export async function installPack(archive: string, language: LiveEngineerCalloutLanguage, installRoot = INSTALL_ROOT, expectedPackageVersion?: string, expectedArchiveSha256?: string): Promise<void> {
  if (expectedArchiveSha256 !== undefined && !HEX_SHA256.test(expectedArchiveSha256)) throw new Error("Invalid expected voice-pack SHA-256");
  if ((await stat(archive)).size > MAX_ARCHIVE_BYTES) throw new Error("Voice-pack archive exceeds size limit");
  const archiveBytes = await readFile(archive);
  if (archiveBytes.byteLength > MAX_ARCHIVE_BYTES) throw new Error("Voice-pack archive exceeds size limit");
  if (expectedArchiveSha256 !== undefined && createHash("sha256").update(archiveBytes).digest("hex") !== expectedArchiveSha256) throw new Error("Voice-pack archive SHA-256 mismatch");
  const entries = await new Bun.Archive(archiveBytes, { format: "zip" }).files();
  if (entries.size > MAX_FILES) throw new Error("Voice-pack archive exceeds extraction limits");
  let unpackedBytes = 0;
  for (const entry of entries.values()) {
    unpackedBytes += entry.size;
    if (!Number.isSafeInteger(entry.size) || entry.size < 0 || unpackedBytes > MAX_UNPACKED_BYTES) throw new Error("Voice-pack archive exceeds extraction limits");
  }
  await mkdir(installRoot, { recursive: true });
  const stage = await mkdtemp(join(installRoot, ".live-engineer-stage-"));
  try {
    const packRoot = join(stage, "pack");
    await mkdir(packRoot);
    const archivePrefix = `${PACK_NAME}/${PACK_DIR}/`;
    for (const [name, entry] of entries) {
      if (!name.startsWith(archivePrefix)) throw new Error("Unsafe voice-pack archive path");
      const normalized = name.slice(archivePrefix.length);
      if (!normalized || !safePath(normalized)) throw new Error("Unsafe voice-pack archive path");
      const target = resolve(packRoot, normalized);
      if (!inside(resolve(packRoot), target)) throw new Error("Unsafe voice-pack archive path");
      await mkdir(join(target, ".."), { recursive: true });
      await writeFile(target, await entry.bytes(), { flag: "wx" });
    }
    await validatePack(packRoot, language, expectedPackageVersion);
    const target = installedVoicePackRoot(language, installRoot), backup = join(stage, "previous");
    await mkdir(join(installRoot, PACK_NAME, PACK_DIR), { recursive: true });
    let hadPrevious = false;
    try { await rename(target, backup); hadPrevious = true; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    try { await rename(packRoot, target); }
    catch (error) {
      // Another process sharing the machine-wide install root may have placed the same pack first.
      if (await validatePack(target, language, expectedPackageVersion).then(() => true, () => false)) return;
      if (hadPrevious) await rename(backup, target);
      throw error;
    }
    await rm(join(installRoot, PACK_NAME, LEGACY_CLIP_DIR), { recursive: true, force: true });
  } finally { await rm(stage, { recursive: true, force: true }); }
}
