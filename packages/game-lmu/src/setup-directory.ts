import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const APP_ID = "2399420";

const VDF_ESCAPES = new Map([["n", "\n"], ["t", "\t"]]);

function readQuoted(text: string, start: number): { value: string; next: number } {
  let value = "";
  let i = start;
  while (i < text.length) {
    const current = text[i++]!;
    if (current === '"') break;
    if (current === "\\" && i < text.length) {
      const escaped = text[i++]!;
      value += VDF_ESCAPES.get(escaped) ?? escaped;
    } else value += current;
  }
  return { value, next: i };
}

function lineEnd(text: string, start: number): number {
  const end = text.indexOf("\n", start);
  return end < 0 ? text.length : end;
}

/** Tokenize Valve KeyValues text without treating comments as data. */
function vdfTokens(text: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '"') {
      const { value, next } = readQuoted(text, i + 1);
      tokens.push(value);
      i = next;
    } else if (text.startsWith("//", i)) {
      i = lineEnd(text, i);
    } else {
      if (ch === "{" || ch === "}") tokens.push(ch);
      i++;
    }
  }
  return tokens;
}

type VdfObject = Map<string, string | VdfObject>;
function vdfObject(text: string, objectName: string): VdfObject | null {
  const tokens = vdfTokens(text);
  let depth = 0;
  for (const token of tokens) {
    if (token === "{") depth++;
    else if (token === "}" && --depth < 0) return null;
  }
  if (depth !== 0) return null;
  const opening = tokens.findIndex((token, index) => token.toLowerCase() === objectName.toLowerCase() && tokens[index + 1] === "{");
  if (opening < 0) return null;
  const parse = (start: number): { object: VdfObject; next: number } => {
    const object: VdfObject = new Map();
    let i = start;
    while (i < tokens.length && tokens[i] !== "}") {
      const key = tokens[i++]!;
      if (tokens[i] === "{") {
        const nested = parse(i + 1);
        object.set(key, nested.object);
        i = nested.next;
      } else if (i < tokens.length) object.set(key, tokens[i++]!);
      else break;
    }
    return { object, next: i + 1 };
  };
  return parse(opening + 2).object;
}

export function parseSteamLibraryPaths(text: string): string[] {
  const object = vdfObject(text, "libraryfolders");
  if (!object) return [];
  const entries: { order: number; path: string }[] = [];
  for (const [key, value] of object) {
    if (!/^\d+$/.test(key)) continue;
    const order = Number(key);
    if (!Number.isSafeInteger(order)) continue;
    const path = typeof value === "string" ? value : [...value].find(([name]) => name.toLowerCase() === "path")?.[1];
    if (typeof path === "string" && path) entries.push({ order, path });
  }
  entries.sort((a, b) => a.order - b.order);
  const seen = new Set<string>();
  return entries.map(({ path }) => path.replace(/\\/g, sep)).filter((path) => {
    const key = resolve(path).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function parseSteamInstallDir(text: string): string | null {
  const object = vdfObject(text, "appstate");
  const value = object?.get("installdir");
  if (typeof value !== "string" || !value || value === "." || value === ".." || /[\\/]/.test(value) || [...value].some((character) => character.charCodeAt(0) <= 31 || character.charCodeAt(0) === 127) || value.trim() !== value) return null;
  return value;
}

function envPath(name: string): string | undefined {
  const value = process.env[name];
  return value?.trim() || undefined;
}

async function steamRootFromRegistry(): Promise<string | null> {
  if (process.platform !== "win32") return null;
  const systemRoot = envPath("SystemRoot");
  if (!systemRoot) return null;
  try {
    const { stdout } = await execFileAsync(join(systemRoot, "System32", "reg.exe"), ["query", "HKCU\\Software\\Valve\\Steam", "/v", "SteamPath"], { timeout: 2000, windowsHide: true });
    const match = stdout.match(/^\s*SteamPath\s+REG_SZ\s+(.+?)\s*$/im);
    return match?.[1] ? resolve(match[1]) : null;
  } catch { return null; }
}

function existingDirectory(path: string): string | null {
  try { return statSync(path).isDirectory() ? resolve(path) : null; } catch { return null; }
}

async function steamRoots(): Promise<string[]> {
  const registry = await steamRootFromRegistry();
  if (registry) return [registry];
  return ["ProgramFiles(x86)", "ProgramFiles"].flatMap((key) => {
    const root = envPath(key);
    return root ? [join(root, "Steam")] : [];
  });
}

function steamLibraries(root: string): string[] {
  try { return [root, ...parseSteamLibraryPaths(readFileSync(join(root, "steamapps", "libraryfolders.vdf"), "utf8"))]; }
  catch { return [root]; }
}

function settingsInLibrary(library: string): string | null {
  let installDir: string | null;
  try { installDir = parseSteamInstallDir(readFileSync(join(library, "steamapps", `appmanifest_${APP_ID}.acf`), "utf8")); }
  catch { return null; }
  return installDir ? existingDirectory(join(library, "steamapps", "common", installDir, "UserData", "player", "Settings")) : null;
}

async function settingsFromSteam(): Promise<string | null> {
  if (process.platform !== "win32") return null;
  const visited = new Set<string>();
  for (const root of await steamRoots()) {
    for (const library of steamLibraries(root)) {
      const key = resolve(library).toLowerCase();
      if (visited.has(key)) continue;
      visited.add(key);
      const settings = settingsInLibrary(library);
      if (settings) return settings;
    }
  }
  return null;
}

/** Find LMU's Settings root, respecting explicit test/process overrides. */
export async function findLMUSetupsDirectory(): Promise<string | null> {
  const home = process.env.RACEIQ_SETUP_HOME;
  if (home !== undefined) return home ? existingDirectory(join(home, "LMU", "UserData", "player", "Settings")) : null;
  const configured = process.env.RACEIQ_LMU_SETUP_DIR;
  if (configured !== undefined) return existingDirectory(configured);
  return settingsFromSteam();
}
