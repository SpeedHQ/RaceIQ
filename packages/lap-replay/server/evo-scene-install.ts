import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { findContentKspkg, Kspkg, type KspkgEntry } from "./kspkg";
import { readMeshMetadata } from "./evo-scene/mesh";
import { manualGameDirectory } from "./game-install-settings";

export interface EvoSceneArchive {
  entries: readonly KspkgEntry[];
  read(path: string): Buffer;
  /** Read mesh metadata for indexing; return full data for other entries. */
  readIndex?(path: string): Buffer;
  readRange(path: string, offset: number, length: number): Buffer;
  exists(path: string): boolean;
  close(): void;
}

export const discoversHostInstalls = process.env.RACEIQ_DISABLE_INSTALL_DISCOVERY !== "1";

export function isLocalAbsolute(path: string): boolean {
  return !path.includes("\0") && (process.platform === "win32" ? /^[A-Za-z]:[\\/]/.test(path) : isAbsolute(path));
}

export function archiveIdentity(path: string): string | undefined {
  if (!isLocalAbsolute(path)) return;
  try {
    const stat = statSync(path, { bigint: true });
    if (stat.isFile()) return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  } catch {
    return;
  }
}

function steamRoots(): string[] {
  if (process.platform === "win32") {
    const { stdout } = spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe"),
      ["query", "HKCU\\Software\\Valve\\Steam", "/v", "SteamPath"], { encoding: "utf8", windowsHide: true, timeout: 500 });
    const steamPath = /^[\t ]*SteamPath[\t ]+REG_SZ[\t ]+([^\r\n]+)/im.exec(stdout ?? "")?.[1]?.trim();
    return [steamPath, join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Steam")]
      .filter((root): root is string => root !== undefined && isLocalAbsolute(root));
  }
  const home = homedir();
  if (process.platform === "darwin") return [join(home, "Library", "Application Support", "Steam")];
  return [join(home, ".local", "share", "Steam"), join(home, ".steam", "steam"),
    join(home, ".var", "app", "com.valvesoftware.Steam", ".local", "share", "Steam")];
}

function steamLibraries(root: string): string[] {
  try {
    const vdf = readFileSync(join(root, "steamapps", "libraryfolders.vdf"), "utf8");
    return [...vdf.matchAll(/^[\t ]*"path"[\t ]+"((?:[^"\\]|\\.)*)"/gmi)]
      .map(match => match[1]!.replace(/\\([\\"])/g, "$1")).filter(isLocalAbsolute);
  } catch {
    return [];
  }
}

export function* steamGameDirectories(name: string) {
  if (!discoversHostInstalls) return;
  for (const root of steamRoots()) {
    for (const library of new Set([root, ...steamLibraries(root)])) {
      yield join(library, "steamapps", "common", name);
    }
  }
}

export function evoArchiveOverride() {
  const manual = manualGameDirectory("ac-evo");
  return manual === undefined ? process.env.AC_EVO_KSPKG : join(manual, "content.kspkg");
}

export function findEvoSceneArchive(explicit: string | undefined): string | undefined {
  if (explicit !== undefined) return archiveIdentity(explicit) ? explicit : undefined;
  for (const directory of steamGameDirectories("Assetto Corsa EVO")) {
    const path = join(directory, "content.kspkg");
    if (archiveIdentity(path)) return path;
  }
  const discovered = process.platform === "win32" && discoversHostInstalls ? findContentKspkg() : null;
  return discovered && archiveIdentity(discovered) ? discovered : undefined;
}

export function evoArchivePath(path: string): string {
  const key = path.replaceAll("/", "\\").replace(/^\\+/, "");
  return /^(?:content|editor)\\/i.test(key) ? key : `content\\${key}`;
}

export function openEvoSceneArchive(path: string): EvoSceneArchive {
  const archive = Kspkg.open(path);
  return {
    entries: archive.entries,
    read: entry => archive.readFile(evoArchivePath(entry)),
    readIndex: entry => {
      const key = evoArchivePath(entry);
      if (!/\.mesh$/i.test(key)) return archive.readFile(key);
      const mesh = archive.find(key);
      if (!mesh || mesh.isDirectory) return archive.readFile(mesh ?? key);
      return readMeshMetadata(mesh.size, (offset, length) => archive.readRange(mesh, offset, length));
    },
    readRange: (entry, offset, length) => {
      const key = evoArchivePath(entry);
      const found = archive.find(key);
      if (!found) throw new Error(`kspkg entry not found: ${key}`);
      return archive.readRange(found, offset, length);
    },
    exists: entry => archive.find(evoArchivePath(entry))?.isDirectory === false,
    close: () => archive.close(),
  };
}
