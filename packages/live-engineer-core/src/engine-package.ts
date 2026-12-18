import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, mkdir, mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { unzipSync } from "fflate";

export const POCKET_TTS_ENGINE_VERSION = "3.3.0";
export const POCKET_TTS_ENGINE_RELEASE_BASE = `https://github.com/SpeedHQ/raceiq-voices/releases/download/pocket-tts-v${POCKET_TTS_ENGINE_VERSION}`;

const MAX_UNPACKED_BYTES = 1024 * 1024 * 1024;
const MAX_FILES = 256;

export type LiveEngineerEngineStatus = {
  state: "installed" | "missing" | "installing" | "unsupported";
  version: string;
  source?: "configured" | "installed" | "path";
  error?: string;
};

export interface PocketTtsEngineAsset {
  name: string;
  sha256: string;
  format: "zip" | "tar.gz";
  executable: string;
}

function asset(target: string, sha256: string, format: PocketTtsEngineAsset["format"]): PocketTtsEngineAsset {
  const directory = `pocket-tts-${POCKET_TTS_ENGINE_VERSION}-${target}`;
  return {
    name: `${directory}.${format}`,
    sha256,
    format,
    executable: `${directory}/${format === "zip" ? "pocket-tts.exe" : "pocket-tts"}`,
  };
}

const ASSETS: Record<string, PocketTtsEngineAsset> = {
  "win32/x64": asset("x86_64-pc-windows-msvc", "98753041f2e65744b989776f87bccb93f1f574a08afe1890c5427ec94cd6309c", "zip"),
  "darwin/arm64": asset("aarch64-apple-darwin", "ee9ca6c7c000ee72c5846e3a8ba01d08f56636d94a614d2259c3f12b8fd69afa", "tar.gz"),
  "darwin/x64": asset("x86_64-apple-darwin", "f04baa94d4fc47a689cc9f11ca2b0ba869dc002f9e78e15d387c6ecaeb1d654b", "tar.gz"),
  "linux/arm64": asset("aarch64-unknown-linux-gnu", "2b9a727bffd86ea6d73370d675cbd91a7db118f11b7f5a60343c2d5da12b187a", "tar.gz"),
  "linux/x64": asset("x86_64-unknown-linux-gnu", "9abff0aa138a804e44052952d8c3bdaae247fb267ca8f4b83fe178897d1a0559", "tar.gz"),
};

export function pocketTtsEngineAsset(platform: string, arch: string): PocketTtsEngineAsset | null {
  return ASSETS[`${platform}/${arch}`] ?? null;
}

export function pocketTtsEngineUrl(engineAsset: PocketTtsEngineAsset, releaseBase = POCKET_TTS_ENGINE_RELEASE_BASE): string {
  return `${releaseBase}/${engineAsset.name}`;
}

export function pocketTtsEngineExecutablePath(installRoot: string, engineAsset: PocketTtsEngineAsset): string {
  return join(installRoot, POCKET_TTS_ENGINE_VERSION, ...engineAsset.executable.split("/"));
}

export function sha256OfFile(path: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolvePromise(hash.digest("hex")));
  });
}

function isSafeRelative(name: string): boolean {
  return name.length > 0 && !name.startsWith("/") && !name.includes("\\") && !/^[a-zA-Z]:/.test(name) && !name.split("/").includes("..");
}

async function extractZip(archive: string, destination: string): Promise<void> {
  const bytes = new Uint8Array(await Bun.file(archive).arrayBuffer());
  let fileCount = 0;
  let unpackedBytes = 0;
  const files = unzipSync(bytes, {
    filter: (file) => {
      fileCount++;
      unpackedBytes += file.originalSize;
      if (fileCount > MAX_FILES || unpackedBytes > MAX_UNPACKED_BYTES) throw new Error("Pocket TTS archive exceeds extraction limits");
      return true;
    },
  });
  const root = resolve(destination);
  for (const [name, content] of Object.entries(files)) {
    if (!isSafeRelative(name)) throw new Error("Unsafe Pocket TTS archive path");
    if (name.endsWith("/")) continue;
    const target = resolve(root, name);
    if (!target.startsWith(root + sep)) throw new Error("Unsafe Pocket TTS archive path");
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

async function extractTarGz(archive: string, destination: string): Promise<void> {
  const proc = Bun.spawn(["tar", "-xzf", archive, "-C", destination], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`Pocket TTS archive extraction failed: ${stderr.trim() || `tar exited ${code}`}`);
}

async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null))?.isFile() ?? false;
}

export async function installPocketTtsEngine(
  archive: string,
  engineAsset: PocketTtsEngineAsset,
  installRoot: string,
  platform: string = process.platform,
): Promise<string> {
  if (await sha256OfFile(archive) !== engineAsset.sha256) throw new Error("Pocket TTS archive SHA-256 mismatch");
  await mkdir(installRoot, { recursive: true });
  const staging = await mkdtemp(join(installRoot, ".stage-"));
  try {
    if (engineAsset.format === "zip") await extractZip(archive, staging);
    else await extractTarGz(archive, staging);
    const staged = join(staging, ...engineAsset.executable.split("/"));
    if (!await isFile(staged)) throw new Error("Pocket TTS archive does not contain the engine executable");
    if (platform !== "win32") await chmod(staged, 0o755);
    const installed = pocketTtsEngineExecutablePath(installRoot, engineAsset);
    const target = join(installRoot, POCKET_TTS_ENGINE_VERSION);
    if (!await isFile(installed)) await rm(target, { recursive: true, force: true });
    try { await rename(staging, target); }
    catch (error) { if (!await isFile(installed)) throw error; }
    return installed;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
