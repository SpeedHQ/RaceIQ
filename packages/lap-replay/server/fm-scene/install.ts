import { statSync } from "node:fs";
import { join } from "node:path";
import { archiveIdentity, isLocalAbsolute, steamGameDirectories } from "../evo-scene-install";
import { manualGameDirectory } from "../game-install-settings";

export function fmDirectoryOverride() {
  return manualGameDirectory("fm-2023") ?? process.env.FM_2023_DIR;
}

export function* fmGameRoots(override = fmDirectoryOverride()) {
  for (const root of override === undefined ? steamGameDirectories("Forza Motorsport") : [override]) {
    if (isLocalAbsolute(root)) yield root;
  }
}

export function fmTracksDirectory(root: string): string | undefined {
  const path = join(root, "media", "pcfamily", "tracks");
  try {
    if (statSync(path, { throwIfNoEntry: false })?.isDirectory()) return path;
  } catch { /* Keep looking if a Steam library is inaccessible. */ }
}

export function fmTracksZipPath(root: string): string {
  return join(root, "media", "base", "ai", "tracks.zip");
}

export function fmDedupePath(root: string): string {
  return join(root, "media", "pcfamily", "dedupe.zip");
}

export function fmInstallIdentity(root: string): string {
  const tracksZip = fmTracksZipPath(root);
  const dedupe = fmDedupePath(root);
  return `${tracksZip}|${archiveIdentity(tracksZip) ?? ""}|${dedupe}|${archiveIdentity(dedupe) ?? ""}`;
}
