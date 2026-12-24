import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { sha256OfFile } from "@raceiq/live-engineer-core/engine-package";
import type { SpeechModelPaths } from "./models";

const MANIFEST = "manifest.json";

interface FileRecord {
  bytes: number;
  sha256: string;
}

type Manifest = Record<string, FileRecord>;

export function readManifest(directory: string): Manifest | null {
  try {
    return JSON.parse(readFileSync(join(directory, MANIFEST), "utf8")) as Manifest;
  } catch {
    return null;
  }
}

export async function writeManifest(directory: string): Promise<void> {
  const manifest: Manifest = {};
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    manifest[relative(directory, path).split(sep).join("/")] = { bytes: statSync(path).size, sha256: await sha256OfFile(path) };
  }
  await writeFile(join(directory, MANIFEST), JSON.stringify(manifest));
}

export const hasSize = (path: string, bytes: number) => statSync(path, { throwIfNoEntry: false })?.size === bytes;

/** A cheap check that every recorded file is present at its recorded size. */
export function isComplete(directory: string, required: readonly string[] = []): boolean {
  const manifest = readManifest(directory);
  return !!manifest && required.every((name) => name in manifest) && Object.entries(manifest).every(([name, file]) => hasSize(join(directory, name), file.bytes));
}

export async function isIntact(path: string, file: FileRecord): Promise<boolean> {
  return hasSize(path, file.bytes) && (await sha256OfFile(path)) === file.sha256;
}

function sha256Sync(path: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  const buffer = new Uint8Array(1 << 20);
  const file = openSync(path, "r");
  try {
    for (let read = readSync(file, buffer); read > 0; read = readSync(file, buffer)) hasher.update(buffer.subarray(0, read));
  } finally {
    closeSync(file);
  }
  return hasher.digest("hex");
}

// Some damaged files make the native engine exit the whole process instead of throwing, so they must never reach it.
export function assertLoadable({ directory, vad, runtime }: SpeechModelPaths, vadSha256: string): void {
  const expected = [[vad, vadSha256]];
  for (const folder of [directory, runtime]) {
    const manifest = readManifest(folder);
    if (!manifest) throw new Error(`Speech files have no manifest: ${folder}`);
    for (const [name, file] of Object.entries(manifest)) expected.push([join(folder, name), file.sha256]);
  }
  for (const [path, sha256] of expected) {
    if (sha256Sync(path) !== sha256) throw new Error(`Speech file is damaged: ${path}`);
  }
}

/** Windows cannot delete or overwrite a loaded library, but it can rename one out of the way. */
export async function discard(path: string): Promise<void> {
  if (!existsSync(path)) return;
  const aside = `${path}.old-${crypto.randomUUID()}`;
  await rename(path, aside);
  await rm(aside, { force: true }).catch(() => {});
}

/** Moves a staged directory into place, or replaces only the files of an existing one that differ from it. */
export async function installDirectory(staged: string, destination: string): Promise<void> {
  if (!existsSync(destination)) return rename(staged, destination);
  await discard(join(destination, MANIFEST));
  for (const [name, file] of Object.entries(readManifest(staged)!)) {
    const target = join(destination, name);
    if (await isIntact(target, file)) continue;
    await discard(target);
    await mkdir(dirname(target), { recursive: true });
    await rename(join(staged, name), target);
  }
  await rename(join(staged, MANIFEST), join(destination, MANIFEST));
}
