import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { eq } from "drizzle-orm";
import { readDb } from "@raceiq/db";
import { sessions } from "@raceiq/db/schema";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import { resolveRecordingDirectory } from "@raceiq/runtime-config/recording-directory";
import { getAllGames } from "@raceiq/shared/games/registry";
export type LayoutMigrationProgress = { status: "idle" | "running" | "success" | "partial" | "error"; done: number; total: number; migrated: number; failed: number; error: string | null; phase?: "waiting-for-session" | "organizing" | "relocating" | null };
type SessionReference = { sessionId: number; oldPath: string; newPath: string };
export type JournalEntry = { source: string; digest: string; destinations: string[]; published: string[]; references: SessionReference[]; cutover: boolean };
export type Journal = { version: 1; root: string; destination: string; phase: "organizing" | "relocating"; entries: JournalEntry[]; progress: LayoutMigrationProgress };
export const journalFile = join(resolveDataDir(), "recording-layout-migration.json");
const extensions = [".bin", ".bin.gz", ".motec.zip"];
export const isCapture = (name: string) => extensions.some((extension) => name.endsWith(extension));
export function expectedDestination(root: string, source: string, owner: string, game: string): string {
  return resolve(join(root, game, owner === "others" ? "others" : "own", basename(source)));
}
export const inside = (root: string, path: string) => { const rel = relative(root, path); return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel); };
export async function validateLegacyPath(root: string, path: string, requireCaptureName = true): Promise<boolean> {
  const parts = relative(root, path).split(sep);
  if (!inside(root, path) || parts.length !== 2 || (requireCaptureName && !isCapture(parts[1]))) return false;
  const rootInfo = await lstat(root).catch(() => null);
  const parent = await lstat(join(root, parts[0])).catch(() => null);
  if (rootInfo?.isSymbolicLink() || (rootInfo && !rootInfo.isDirectory()) || parent?.isSymbolicLink() || (parent && !parent.isDirectory())) return false;
  const file = await lstat(path).catch(() => null);
  return file === null || (file.isFile() && !file.isSymbolicLink());
}
export async function canonicalFilesystemPath(path: string): Promise<string> {
  let current = resolve(path);
  const suffix: string[] = [];
  while (true) {
    try { return resolve(await realpath(current), ...suffix); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(current);
      if (parent === current) throw error;
      suffix.unshift(basename(current));
      current = parent;
    }
  }
}
export async function readJournal(): Promise<Journal | null> {
  const journalInfo = await lstat(journalFile).catch((error) => { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; });
  if (!journalInfo) return null;
  if (!journalInfo.isFile() || journalInfo.isSymbolicLink()) throw new Error("Unsafe recording migration journal");
  let value: unknown;
  try { value = JSON.parse(await readFile(journalFile, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  if (!value || typeof value !== "object") throw new Error("Invalid recording migration journal");
  const journal = value as Journal;
  if (typeof journal.root === "string" && journal.destination === undefined) journal.destination = journal.root;
  if (typeof journal.root === "string" && journal.phase === undefined) journal.phase = "organizing";
  const knownGames = new Set<string>(getAllGames().map((game) => game.id));
  if (journal.version !== 1 || typeof journal.root !== "string" || !isAbsolute(journal.root) || resolve(journal.root) !== journal.root ||
      typeof journal.destination !== "string" || !isAbsolute(journal.destination) || resolve(journal.destination) !== journal.destination ||
      !["organizing", "relocating"].includes(journal.phase) || !Array.isArray(journal.entries) || !journal.progress ||
      !["idle", "running", "success", "partial", "error"].includes(journal.progress.status)) throw new Error("Invalid recording migration journal");
  const currentRoot = await canonicalFilesystemPath(resolveRecordingDirectory());
  const sourceRoot = await canonicalFilesystemPath(journal.root);
  const destinationRoot = await canonicalFilesystemPath(journal.destination);
  if (currentRoot !== sourceRoot && currentRoot !== destinationRoot) throw new Error("Recording migration journal belongs to a different recording root");
  const relocated = currentRoot === destinationRoot && currentRoot !== sourceRoot;
  const sources = new Set<string>();
  for (const entry of journal.entries) {
    if (!entry || typeof entry.source !== "string" || resolve(entry.source) !== entry.source || !inside(journal.root, entry.source) ||
      (!relocated && !(await validateLegacyPath(journal.root, entry.source, false))) ||
      !knownGames.has(relative(journal.root, entry.source).split(sep)[0]) || typeof entry.digest !== "string" || !/^[a-f0-9]{64}$/.test(entry.digest) || !Array.isArray(entry.destinations) || !Array.isArray(entry.published) || !Array.isArray(entry.references) ||
      typeof entry.cutover !== "boolean" || entry.destinations.length === 0 || new Set(entry.destinations).size !== entry.destinations.length || sources.has(entry.source) ||
      entry.published.some((path) => !entry.destinations.includes(path))) throw new Error("Unsafe recording migration journal");
    sources.add(entry.source);
    for (const destination of entry.destinations) {
      const parts = relative(journal.root, destination).split(sep);
      if (!isAbsolute(destination) || !inside(journal.root, destination) || resolve(destination) !== destination ||
        !knownGames.has(parts[0]) || !["own", "others"].includes(parts[1]) || parts.length !== 3 || parts[2] !== basename(entry.source)) throw new Error("Unsafe recording migration destination");
    }
    for (const ref of entry.references) {
      if (!Number.isSafeInteger(ref.sessionId) || typeof ref.oldPath !== "string" || !isAbsolute(ref.oldPath) || resolve(ref.oldPath) !== ref.oldPath ||
          !entry.destinations.includes(ref.newPath) || await canonicalFilesystemPath(ref.oldPath) !== await canonicalFilesystemPath(entry.source)) throw new Error("Unsafe recording migration reference");
      const oldInfo = await lstat(ref.oldPath).catch(() => null);
      if (oldInfo?.isSymbolicLink()) throw new Error("Unsafe recording migration reference source");
    }
  }
  for (const entry of journal.entries) {
    let referenced = false;
    for (const ref of entry.references) {
      const row = await readDb.select({ gameId: sessions.gameId, ownership: sessions.ownership, rawFile: sessions.rawFile }).from(sessions).where(eq(sessions.id, ref.sessionId)).get();
      if (row && expectedDestination(journal.root, ref.oldPath, row.ownership, row.gameId) !== ref.newPath) throw new Error("Unsafe recording migration reference destination");
      if (row && (row.rawFile === ref.oldPath || row.rawFile === ref.newPath || row.rawFile === expectedDestination(journal.destination, ref.oldPath, row.ownership, row.gameId))) referenced = true;
    }
    if (!isCapture(basename(entry.source)) && !referenced) throw new Error("Unreferenced non-recording file in migration journal");
    if (!entry.references.length && (entry.destinations.length !== 1 || entry.destinations[0] !== expectedDestination(journal.root, entry.source, "mine", relative(journal.root, entry.source).split(sep)[0]))) throw new Error("Unsafe orphan recording destination");
  }
  return journal;
}
export async function hasPendingLayoutMigration(): Promise<boolean> {
  const journal = await readJournal();
  return Boolean(journal);
}
