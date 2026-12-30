import { createHash } from "node:crypto";
import { constants } from "node:fs";
import type { Stats } from "node:fs";
import { lstat, open, readdir, realpath, rm, stat, type FileHandle } from "node:fs/promises";
import { basename, extname, join, resolve, sep } from "node:path";
import { findLMUSetupsDirectory } from "@raceiq/game-lmu/setup-directory";
import { resolveLMUTrack } from "@raceiq/game-lmu-metadata/catalog";
import { parseSVM, writeSVM, type SvmDocument, type SvmEdit } from "@raceiq/game-lmu-metadata/setups/svm";
import { getSvmFieldAccess } from "@raceiq/game-lmu-metadata/setups/capabilities";
import { isPathWithinSetupsFolder } from "./path-containment";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";

const MAX_SOURCE_BYTES = 1024 * 1024;

type Failure = { ok: false; status: 400 | 404 | 409 | 500; error: string; code?: "name-taken" };
type Success<T> = { ok: true; value: T };
type Result<T> = Success<T> | Failure;
type ValidFile = { bytes: Uint8Array; parsed: SvmDocument };
type SettingsRoot = { root: string; realRoot: string };
type SetupContent = { fileName: string; path: string; contentBase64: string; sha256: string };
type TrackFolder = { folder: string; trackId: string | null; trackName: string };
type ListedIdentity = { carId: string | null; carName: string | null; className: string | null; error: string | null };
type ListedSetup = { path: string; fileName: string; trackFolder: string; trackId: string | null; trackName: string } & ListedIdentity;

function fail(status: Failure["status"], error: string): Failure { return { ok: false, status, error }; }
function sha256(bytes: Uint8Array): string { return createHash("sha256").update(bytes).digest("hex"); }
function setupContent(path: string, bytes: Uint8Array): SetupContent {
  return { fileName: basename(path), path, contentBase64: Buffer.from(bytes).toString("base64"), sha256: sha256(bytes) };
}
function validBase64(value: string): Uint8Array | null {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return null;
  const buffer = Buffer.from(value, "base64");
  if (buffer.toString("base64") !== value) return null;
  return new Uint8Array(buffer);
}

async function canonicalRoot(): Promise<SettingsRoot | null> {
  const root = await findLMUSetupsDirectory();
  if (!root) return null;
  try {
    const realRoot = await realpath(root);
    if (!(await stat(realRoot)).isDirectory()) return null;
    return { root: resolve(root), realRoot };
  } catch { return null; }
}

function relativeParts(input: string): string[] | null {
  if (!input || input.includes("\\") || input.startsWith("/") || input.includes("\0")) return null;
  const parts = input.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return null;
  return parts;
}

async function guardedPath(root: SettingsRoot, relative: string, directory = false): Promise<Result<string>> {
  const parts = relativeParts(relative);
  if (!parts) return fail(400, "Path must be a relative path inside LMU Settings");
  const candidate = resolve(root.root, ...parts);
  if (!isPathWithinSetupsFolder(candidate, root.root)) return fail(400, "Path must be inside LMU Settings");
  try {
    const real = await realpath(candidate);
    if (!isPathWithinSetupsFolder(real, root.realRoot) || !(await stat(real))[directory ? "isDirectory" : "isFile"]()) return fail(400, "Path must be inside LMU Settings");
    return { ok: true, value: real };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fail(404, directory ? "Track folder not found" : "Setup file not found");
    return fail(500, "Could not inspect LMU setup path");
  }
}

/** Null when the file is over the limit; checked before any of it is loaded. */
async function readSource(path: string): Promise<Buffer | null> {
  const handle = await open(path, constants.O_RDONLY);
  try {
    if ((await handle.stat()).size > MAX_SOURCE_BYTES) return null;
    const bytes = await handle.readFile();
    return bytes.length > MAX_SOURCE_BYTES ? null : bytes;
  } finally {
    await handle.close();
  }
}

function parseDocument(bytes: Uint8Array): Result<SvmDocument> {
  const parsed = parseSVM(bytes);
  if (!parsed.ok) return fail(400, `Invalid SVM${parsed.line === null ? "" : ` at line ${parsed.line}`}: ${parsed.error}`);
  return { ok: true, value: parsed.document };
}

async function readValidFile(root: SettingsRoot, path: string): Promise<Result<ValidFile>> {
  if (!path.toLowerCase().endsWith(".svm")) return fail(400, "Only .svm setup files are supported");
  const guarded = await guardedPath(root, path);
  if (!guarded.ok) return guarded;
  let bytes: Buffer | null;
  try { bytes = await readSource(guarded.value); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? fail(404, "Setup file not found") : fail(500, "Could not read setup file"); }
  if (!bytes) return fail(400, "Setup file exceeds 1 MiB limit");
  const parsed = parseDocument(bytes);
  return parsed.ok ? { ok: true, value: { bytes, parsed: parsed.value } } : parsed;
}

const ROOT_FOLDER: TrackFolder = { folder: "", trackId: null, trackName: "Root" };

function unidentified(error: string): ListedIdentity {
  return { carId: null, carName: null, className: null, error };
}

function identifySetup(bytes: Uint8Array | null): ListedIdentity {
  if (!bytes) return unidentified("Setup file exceeds 1 MiB limit");
  const parsed = parseSVM(bytes);
  if (!parsed.ok) return unidentified(`${parsed.error}${parsed.line ? ` (line ${parsed.line})` : ""}`);
  const { carId, carName, className } = parsed.document;
  return { carId, carName, className, error: null };
}

async function addFile(root: SettingsRoot, files: ListedSetup[], absolute: string, track: TrackFolder): Promise<void> {
  const fileName = basename(absolute);
  if (!fileName.toLowerCase().endsWith(".svm")) return;
  const path = absolute.slice(root.realRoot.length + 1).split(sep).join("/");
  const entry = { path, fileName, trackFolder: track.folder, trackId: track.trackId, trackName: track.trackName };
  try {
    if (!isPathWithinSetupsFolder(await realpath(absolute), root.realRoot)) return;
    files.push({ ...entry, ...identifySetup(await readSource(absolute)) });
  } catch {
    files.push({ ...entry, ...unidentified("Could not read setup file") });
  }
}

async function resolveRootEntry(root: SettingsRoot, absolute: string): Promise<{ real: string; isFile: boolean } | null> {
  try {
    const real = await realpath(absolute);
    if (!isPathWithinSetupsFolder(real, root.realRoot)) return null;
    const stats = await stat(real);
    return stats.isFile() || stats.isDirectory() ? { real, isFile: stats.isFile() } : null;
  } catch { return null; }
}

/** An entry that cannot be inspected stays listed, so its read error reaches the user. */
async function isListableTrackEntry(root: SettingsRoot, absolute: string): Promise<boolean> {
  try {
    const real = await realpath(absolute);
    return isPathWithinSetupsFolder(real, root.realRoot) && (await stat(real)).isFile();
  } catch { return true; }
}

function describeTrackFolder(folder: string): TrackFolder {
  const track = resolveLMUTrack(folder);
  return { folder, trackId: track?.id ?? null, trackName: track?.name ?? folder };
}

/** False when the folder itself cannot be read. */
async function addTrackFiles(root: SettingsRoot, files: ListedSetup[], absolute: string, real: string, track: TrackFolder): Promise<boolean> {
  const children = await readdir(real, { withFileTypes: true }).catch(() => null);
  if (!children) return false;
  for (const child of children) {
    const childPath = join(absolute, child.name);
    if (await isListableTrackEntry(root, childPath)) await addFile(root, files, childPath, track);
  }
  return true;
}

export async function listLMUSetups() {
  const root = await canonicalRoot();
  if (!root) return { baseDir: null, tracks: [], files: [], error: "LMU Settings folder not found" };
  const tracks: TrackFolder[] = [];
  const files: ListedSetup[] = [];
  const unreadableFolders: string[] = [];
  try {
    for (const entry of await readdir(root.realRoot, { withFileTypes: true })) {
      const absolute = join(root.realRoot, entry.name);
      const resolved = await resolveRootEntry(root, absolute);
      if (!resolved) continue;
      if (resolved.isFile) {
        await addFile(root, files, absolute, ROOT_FOLDER);
        continue;
      }
      const track = describeTrackFolder(entry.name);
      tracks.push(track);
      if (!(await addTrackFiles(root, files, absolute, resolved.real, track))) unreadableFolders.push(entry.name);
    }
  } catch { return { baseDir: root.root, tracks, files, error: "Could not read LMU Settings folder" }; }
  return { baseDir: root.root, tracks, files, error: unreadableFolders.length > 0 ? `Could not read track folder: ${unreadableFolders.join(", ")}` : null };
}

export async function getLMUSetupContent(path: string): Promise<Result<SetupContent>> {
  const root = await canonicalRoot();
  if (!root) return fail(404, "LMU Settings folder not found");
  const file = await readValidFile(root, path);
  if (!file.ok) return file;
  return { ok: true, value: setupContent(path, file.value.bytes) };
}

/** Absolute location of a setup path relative to the Settings folder. */
export async function resolveLMUSetupPath(path: string): Promise<string | null> {
  const root = await canonicalRoot();
  if (!root) return null;
  const guarded = await guardedPath(root, path);
  return guarded.ok ? guarded.value : null;
}

export interface SaveLMUSetupInput {
  source: { kind: "file"; path: string; sha256: string } | { kind: "upload"; contentBase64: string; trackFolder: string };
  fileName: string;
  edits: SvmEdit[];
}

function isPlainFileName(input: string): boolean {
  if (typeof input !== "string" || !input || input.trim() !== input) return false;
  const hasControlCharacter = [...input].some((character) => character.charCodeAt(0) <= 31 || character.charCodeAt(0) === 127);
  return !hasControlCharacter && !/[<>:"/\\|?*]/.test(input) && !/[. ]$/.test(input);
}

function isWindowsDeviceName(fileName: string): boolean {
  const device = fileName.replace(/\.svm$/i, "").split(".")[0]!.toUpperCase();
  return /^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])$/.test(device);
}

function checkedFileName(input: string): string | null {
  if (!isPlainFileName(input)) return null;
  const output = extname(input) ? input : `${input}.svm`;
  if (extname(output).toLowerCase() !== ".svm" || output.length > 160 || basename(output) !== output) return null;
  return isWindowsDeviceName(output) ? null : output;
}

async function createExclusive(target: string): Promise<Result<FileHandle>> {
  try {
    return { ok: true, value: await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return { ...fail(409, "Setup file already exists; choose another name"), code: "name-taken" };
    throw error;
  }
}

async function removeCreatedFile(target: string, created: Stats | undefined): Promise<void> {
  try {
    const current = await lstat(target);
    if (!created || (current.dev === created.dev && current.ino === created.ino)) await rm(target);
  } catch { /* target disappeared or was replaced */ }
}

/** False when the write failed and the new file was cleaned up. */
async function writeCreatedFile(handle: FileHandle, target: string, bytes: Uint8Array): Promise<boolean> {
  let created: Stats | undefined;
  try {
    created = await handle.stat();
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    return true;
  } catch {
    await handle.close().catch(() => {});
    await removeCreatedFile(target, created);
    return false;
  }
}

function saveFailure(error: unknown, trackFolder: string): Failure {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") return fail(500, "Could not save setup file");
  return fail(404, trackFolder ? "Track folder not found" : "LMU Settings folder not found");
}

async function saveExclusive(root: SettingsRoot, trackFolder: string, fileName: string, bytes: Uint8Array): Promise<Result<SetupContent>> {
  const parent: Result<string> = trackFolder ? await guardedPath(root, trackFolder, true) : { ok: true, value: root.realRoot };
  if (!parent.ok) return parent;
  try {
    const freshParent = await realpath(parent.value);
    if (!isPathWithinSetupsFolder(freshParent, root.realRoot, true)) return fail(400, "Track folder must be inside LMU Settings");
    const target = join(freshParent, fileName);
    if (!isPathWithinSetupsFolder(target, root.realRoot)) return fail(400, "Target must be inside LMU Settings");
    const handle = await createExclusive(target);
    if (!handle.ok) return handle;
    if (!(await writeCreatedFile(handle.value, target, bytes))) return fail(500, "Could not write setup file");
    return { ok: true, value: setupContent(trackFolder ? `${trackFolder}/${fileName}` : fileName, bytes) };
  } catch (error) {
    return saveFailure(error, trackFolder);
  }
}

type FileSource = Extract<SaveLMUSetupInput["source"], { kind: "file" }>;
type UploadSource = Extract<SaveLMUSetupInput["source"], { kind: "upload" }>;

async function loadFileSource(root: SettingsRoot, source: FileSource): Promise<Result<SvmDocument>> {
  const file = await readValidFile(root, source.path);
  if (!file.ok) return file;
  if (!/^[a-f0-9]{64}$/i.test(source.sha256) || sha256(file.value.bytes) !== source.sha256.toLowerCase()) return fail(409, "Source setup changed; reload it before saving");
  return { ok: true, value: file.value.parsed };
}

async function loadUploadSource(root: SettingsRoot, source: UploadSource): Promise<Result<SvmDocument>> {
  const uploaded = validBase64(source.contentBase64);
  if (!uploaded) return fail(400, "Invalid base64 setup content");
  if (uploaded.length > MAX_SOURCE_BYTES) return fail(400, "Setup file exceeds 1 MiB limit");
  const document = parseDocument(uploaded);
  if (!document.ok || source.trackFolder === "") return document;
  const track = await guardedPath(root, source.trackFolder, true);
  return track.ok ? document : track;
}

function lockedEditFailure(document: SvmDocument, edits: readonly SvmEdit[]): Failure | null {
  for (const edit of edits) {
    const access = getSvmFieldAccess(document, edit.id);
    if (!access.editable) return fail(400, access.reason ?? `Field ${edit.id} is not editable`);
  }
  return null;
}

export async function saveLMUSetup(input: SaveLMUSetupInput): Promise<Result<SetupContent>> {
  const { source, edits } = input;
  const root = await canonicalRoot();
  if (!root) return fail(404, "LMU Settings folder not found");
  const fileName = checkedFileName(input.fileName);
  if (!fileName) return fail(400, "Choose a valid .svm filename (maximum 160 characters)");
  if (!Array.isArray(edits) || (source.kind === "file" && edits.length === 0)) return fail(400, "At least one nonzero setup edit is required");
  const document = source.kind === "file" ? await loadFileSource(root, source) : await loadUploadSource(root, source);
  if (!document.ok) return document;
  try {
    const locked = lockedEditFailure(document.value, edits);
    if (locked) return locked;
    const trackFolder = source.kind === "file" ? source.path.split("/").slice(0, -1).join("/") : source.trackFolder;
    const result = await saveExclusive(root, trackFolder, fileName, writeSVM(document.value, edits));
    if (result.ok) wsManager.broadcastNotification({ type: "lmu-setups-updated" });
    return result;
  } catch (error) { return fail(400, error instanceof Error ? error.message : "Invalid SVM edit"); }
}
