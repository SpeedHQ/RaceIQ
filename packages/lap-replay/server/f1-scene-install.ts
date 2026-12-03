import { statSync } from "node:fs";
import { join } from "node:path";
import { isLocalAbsolute, steamGameDirectories } from "./evo-scene-install";
import { manualGameDirectory } from "./game-install-settings";

export function f1DirectoryOverride() {
  return manualGameDirectory("f1-2025") ?? process.env.F1_25_DIR;
}

export function* f1GameRoots(override = f1DirectoryOverride()) {
  for (const root of override === undefined ? steamGameDirectories("F1 25") : [override]) {
    if (isLocalAbsolute(root)) yield root;
  }
}

export function f1TracksDirectory(root: string): string | undefined {
  const path = join(root, "2025_asset_groups", "environment_package", "tracks");
  try {
    if (statSync(path, { throwIfNoEntry: false })?.isDirectory()) return path;
  } catch { /* Keep looking if a Steam library is inaccessible. */ }
}

export function f1CarArchive(root: string): string {
  return join(root, "2025_asset_groups", "f1_2025_vehicle_package", "teams", "mclaren", "wep", "mclaren.erp");
}
