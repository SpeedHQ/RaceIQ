import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { USER_DATA_DIR } from "@raceiq/runtime-config/paths";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { resolvePocketTtsExecutable } from "./pocket-tts-executable";

export const BUILT_IN_VOICE_ID = "aussie-short";
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const EXPORT_TIMEOUT_MS = 60_000;
const AUDIO_EXTENSIONS = new Set(["wav", "flac", "mp3", "ogg", "m4a"]);

export interface LiveEngineerVoice {
  voiceId: string;
  displayName: string;
  source: "built-in" | "pack" | "custom";
}

export interface PackVoice {
  voiceId: string;
  displayName: string;
  path: string;
  isDefault: boolean;
}

interface CustomVoiceRecord {
  voiceId: string;
  displayName: string;
  createdAt: string;
}

export type AddVoiceResult =
  | { ok: true; voice: LiveEngineerVoice }
  | { ok: false; status: 400; error: "invalid-audio" | "invalid-name" | "too-large" }
  | { ok: false; status: 503; error: "unavailable"; reason: "executable-missing" }
  | { ok: false; status: 422; error: "export-failed"; detail: string };

export type SelectVoiceResult = { ok: true; selectedVoiceId: string } | { ok: false };
export type RemoveVoiceResult = { ok: true } | { ok: false; status: 400 | 404 };

export interface LiveEngineerVoiceLibraryOptions {
  dataDir?: string;
  packVoices?: () => PackVoice[];
  loadSettings?: () => { pocketTtsPath: string; liveEngineerVoiceId: string };
  saveSelectedVoiceId?: (voiceId: string) => void;
  resolveOnPath?: (name: string) => string | null;
  buildCommand?: (executable: string, args: string[]) => string[];
  exportTimeoutMs?: number;
}

export interface LiveEngineerVoiceLibrary {
  list(): Promise<{ selectedVoiceId: string; voices: LiveEngineerVoice[] }>;
  selectedVoicePath(): string | null;
  add(file: unknown, name: unknown): Promise<AddVoiceResult>;
  select(voiceId: string): Promise<SelectVoiceResult>;
  remove(voiceId: string): Promise<RemoveVoiceResult>;
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 20).replace(/-+$/, "") || "voice";
}

export function createLiveEngineerVoiceLibrary(options: LiveEngineerVoiceLibraryOptions = {}): LiveEngineerVoiceLibrary {
  const dataDir = options.dataDir ?? USER_DATA_DIR;
  const packVoices = options.packVoices ?? (() => []);
  const readSettings = options.loadSettings ?? loadSettings;
  const saveSelected = options.saveSelectedVoiceId ?? ((voiceId: string) => saveSettings({ ...loadSettings(), liveEngineerVoiceId: voiceId }));
  const resolveOnPath = options.resolveOnPath ?? ((name: string) => Bun.which(name));
  const buildCommand = options.buildCommand ?? ((executable: string, args: string[]) => [executable, ...args]);
  const exportTimeoutMs = options.exportTimeoutMs ?? EXPORT_TIMEOUT_MS;
  const customDir = join(dataDir, "live-engineer", "voices", "custom");
  const indexPath = join(customDir, "voices.json");
  const customPath = (voiceId: string) => join(customDir, `${voiceId}.safetensors`);

  function readIndexSync(): CustomVoiceRecord[] {
    try {
      const parsed: unknown = JSON.parse(readFileSync(indexPath, "utf8"));
      return Array.isArray(parsed) ? parsed.filter((entry): entry is CustomVoiceRecord => typeof entry?.voiceId === "string" && typeof entry?.displayName === "string") : [];
    } catch {
      return [];
    }
  }

  async function writeIndex(records: CustomVoiceRecord[]): Promise<void> {
    await mkdir(customDir, { recursive: true });
    await writeFile(indexPath, `${JSON.stringify(records, null, 2)}\n`);
  }

  function customRecords(): CustomVoiceRecord[] {
    return readIndexSync().filter((record) => existsSync(customPath(record.voiceId)));
  }

  function resolveSelection(): { voiceId: string; path: string | null } {
    const saved = readSettings().liveEngineerVoiceId;
    const pack = packVoices();
    if (saved && saved !== BUILT_IN_VOICE_ID) {
      if (customRecords().some((record) => record.voiceId === saved)) return { voiceId: saved, path: customPath(saved) };
      const packed = pack.find((voice) => voice.voiceId === saved);
      if (packed) return { voiceId: packed.voiceId, path: packed.path };
    }
    if (saved === BUILT_IN_VOICE_ID) return { voiceId: BUILT_IN_VOICE_ID, path: null };
    const fallback = pack.find((voice) => voice.isDefault);
    return fallback ? { voiceId: fallback.voiceId, path: fallback.path } : { voiceId: BUILT_IN_VOICE_ID, path: null };
  }

  async function runExport(input: string, output: string): Promise<AddVoiceResult | null> {
    const executable = resolvePocketTtsExecutable(readSettings().pocketTtsPath, resolveOnPath);
    if (!("path" in executable)) return { ok: false, status: 503, error: "unavailable", reason: "executable-missing" };
    let proc: Bun.Subprocess<"ignore", "ignore", "pipe">;
    try {
      proc = Bun.spawn(buildCommand(executable.path, ["export-voice", input, output]), { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    } catch (error) {
      return { ok: false, status: 422, error: "export-failed", detail: error instanceof Error ? error.message : String(error) };
    }
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; proc.kill(); }, exportTimeoutMs);
    const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
    clearTimeout(timer);
    if (timedOut) return { ok: false, status: 422, error: "export-failed", detail: "timed out" };
    if (code !== 0 || !existsSync(output)) {
      return { ok: false, status: 422, error: "export-failed", detail: stderr.trim().split(/\r?\n/).pop() || `exited with code ${code}` };
    }
    return null;
  }

  return {
    async list() {
      const voices: LiveEngineerVoice[] = [
        { voiceId: BUILT_IN_VOICE_ID, displayName: "Aussie (built-in)", source: "built-in" },
        ...packVoices().map((voice) => ({ voiceId: voice.voiceId, displayName: voice.displayName, source: "pack" as const })),
        ...customRecords().map((record) => ({ voiceId: record.voiceId, displayName: record.displayName, source: "custom" as const })),
      ];
      return { selectedVoiceId: resolveSelection().voiceId, voices };
    },
    selectedVoicePath: () => resolveSelection().path,
    async add(file, rawName) {
      const name = typeof rawName === "string" ? rawName.trim() : "";
      if (name.length < 1 || name.length > 40) return { ok: false, status: 400, error: "invalid-name" };
      if (!(file instanceof File)) return { ok: false, status: 400, error: "invalid-audio" };
      const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
      if (!AUDIO_EXTENSIONS.has(extension) || file.size === 0) return { ok: false, status: 400, error: "invalid-audio" };
      if (file.size > MAX_UPLOAD_BYTES) return { ok: false, status: 400, error: "too-large" };
      const voiceId = `custom-${slugify(name)}-${crypto.randomUUID().slice(0, 6)}`;
      await mkdir(customDir, { recursive: true });
      const temp = join(customDir, `${voiceId}.upload.${extension}`);
      const partial = join(customDir, `${voiceId}.partial.safetensors`);
      try {
        await writeFile(temp, new Uint8Array(await file.arrayBuffer()));
        const failure = await runExport(temp, partial);
        if (failure) return failure;
        await rename(partial, customPath(voiceId));
      } finally {
        await Promise.all([rm(temp, { force: true }), rm(partial, { force: true })]);
      }
      const record: CustomVoiceRecord = { voiceId, displayName: name, createdAt: new Date().toISOString() };
      await writeIndex([...customRecords(), record]);
      saveSelected(voiceId);
      return { ok: true, voice: { voiceId, displayName: name, source: "custom" } };
    },
    async select(voiceId) {
      const known = voiceId === BUILT_IN_VOICE_ID
        || packVoices().some((voice) => voice.voiceId === voiceId)
        || customRecords().some((record) => record.voiceId === voiceId);
      if (!known) return { ok: false };
      saveSelected(voiceId);
      return { ok: true, selectedVoiceId: voiceId };
    },
    async remove(voiceId) {
      const records = customRecords();
      if (!records.some((record) => record.voiceId === voiceId)) {
        const builtIn = voiceId === BUILT_IN_VOICE_ID || packVoices().some((voice) => voice.voiceId === voiceId);
        return { ok: false, status: builtIn ? 400 : 404 };
      }
      await writeIndex(records.filter((record) => record.voiceId !== voiceId));
      await rm(customPath(voiceId), { force: true });
      return { ok: true };
    },
  };
}
