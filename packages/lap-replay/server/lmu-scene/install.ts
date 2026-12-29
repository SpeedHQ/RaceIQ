import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { isLocalAbsolute, steamGameDirectories } from "../evo-scene-install";
import { manualGameDirectory } from "../game-install-settings";

export function lmuDirectoryOverride() {
  return manualGameDirectory("lmu") ?? process.env.LMU_DIR;
}

export function* lmuGameRoots(override = lmuDirectoryOverride()) {
  for (const root of override === undefined ? steamGameDirectories("Le Mans Ultimate") : [override]) {
    if (isLocalAbsolute(root)) yield root;
  }
}

export function lmuLocationsDirectory(root: string): string | undefined {
  const path = join(root, "Installed", "Locations");
  try {
    if (statSync(path, { throwIfNoEntry: false })?.isDirectory()) return path;
  } catch { /* Keep looking if a Steam library is inaccessible. */ }
}

export function subdirectories(path: string): string[] {
  return readdirSync(path, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
}

/** Changes when a track or a track version is installed or removed. */
export function lmuInstallIdentity(locations: string): string {
  try {
    return subdirectories(locations).map(name => `${name}:${statSync(join(locations, name)).mtimeMs}`).join("|");
  } catch {
    return "";
  }
}
