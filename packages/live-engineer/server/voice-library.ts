import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { USER_DATA_DIR } from "@raceiq/runtime-config/paths";
import type { LiveEngineerVoiceGender } from "@raceiq/live-engineer-core/audio-package";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { LIVE_ENGINEER_CALLOUT_LANGUAGES, resolveCalloutLanguage, type LiveEngineerCalloutLanguage, type LiveEngineerCalloutLanguageSetting } from "@raceiq/shared/platform/i18n/callout-languages";
import { resolvePocketTtsExecutable } from "./pocket-tts-executable";

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const EXPORT_TIMEOUT_MS = 60_000;
const AUDIO_EXTENSIONS = new Set(["wav", "flac", "mp3", "ogg", "m4a"]);

export interface LiveEngineerVoice {
  voiceId: string;
  displayName: string;
  source: "pack" | "custom";
  gender?: LiveEngineerVoiceGender;
}

export interface PackVoice {
  voiceId: string;
  displayName: string;
  language: LiveEngineerCalloutLanguage;
  gender: LiveEngineerVoiceGender;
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

interface VoiceLibrarySettings {
  pocketTtsPath: string;
  liveEngineerVoiceIds: Partial<Record<LiveEngineerCalloutLanguage, string>>;
  liveEngineerCalloutLanguage?: LiveEngineerCalloutLanguageSetting;
  language?: string;
}

export interface LiveEngineerVoiceLibraryOptions {
  dataDir?: string;
  packVoices?: (language: LiveEngineerCalloutLanguage) => PackVoice[];
  loadSettings?: () => VoiceLibrarySettings;
  saveSelectedVoiceId?: (language: LiveEngineerCalloutLanguage, voiceId: string) => void;
  onVoiceSelected?: () => void;
  resolveOnPath?: (name: string) => string | null;
  resolveInstalledEngine?: () => string | null;
  buildCommand?: (executable: string, args: string[]) => string[];
  exportTimeoutMs?: number;
}

export interface LiveEngineerVoiceLibrary {
  list(): Promise<{ language: LiveEngineerCalloutLanguage; selectedVoiceId: string; voices: LiveEngineerVoice[] }>;
  selectedVoicePath(language?: LiveEngineerCalloutLanguage): string | null;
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
  const saveSelected = options.saveSelectedVoiceId ?? ((language: LiveEngineerCalloutLanguage, voiceId: string) => {
    const current = loadSettings();
    saveSettings({ ...current, liveEngineerVoiceIds: { ...current.liveEngineerVoiceIds, [language]: voiceId } });
  });
  const resolveOnPath = options.resolveOnPath ?? ((name: string) => Bun.which(name));
  const resolveInstalledEngine = options.resolveInstalledEngine ?? (() => null);
  const buildCommand = options.buildCommand ?? ((executable: string, args: string[]) => [executable, ...args]);
  const exportTimeoutMs = options.exportTimeoutMs ?? EXPORT_TIMEOUT_MS;
  const customDir = join(dataDir, "live-engineer", "voices", "custom");
  const indexPath = join(customDir, "voices.json");
  const customPath = (voiceId: string) => join(customDir, `${voiceId}.safetensors`);

  function activeLanguage(): LiveEngineerCalloutLanguage {
    const settings = readSettings();
    return resolveCalloutLanguage(settings.liveEngineerCalloutLanguage ?? "default", settings.language ?? "en");
  }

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

  function resolveSelection(language: LiveEngineerCalloutLanguage): { voiceId: string; path: string | null } {
    const saved = readSettings().liveEngineerVoiceIds[language];
    const pack = packVoices(language);
    if (language === "en" && saved && customRecords().some((record) => record.voiceId === saved)) return { voiceId: saved, path: customPath(saved) };
    const packed = saved ? pack.find((voice) => voice.voiceId === saved) : undefined;
    if (packed) return { voiceId: packed.voiceId, path: packed.path };
    const fallback = pack.find((voice) => voice.isDefault);
    if (fallback) return { voiceId: fallback.voiceId, path: fallback.path };
    return { voiceId: "", path: null };
  }

  async function runExport(input: string, output: string): Promise<AddVoiceResult | null> {
    const executable = resolvePocketTtsExecutable(readSettings().pocketTtsPath, resolveOnPath, resolveInstalledEngine);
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
      const language = activeLanguage();
      const voices: LiveEngineerVoice[] = [
        ...packVoices(language)
          .map((voice) => ({ voiceId: voice.voiceId, displayName: voice.displayName, source: "pack" as const, gender: voice.gender })),
        ...(language === "en" ? customRecords().map((record) => ({ voiceId: record.voiceId, displayName: record.displayName, source: "custom" as const })) : []),
      ];
      return { language, selectedVoiceId: resolveSelection(language).voiceId, voices };
    },
    selectedVoicePath: (language = activeLanguage()) => resolveSelection(language).path,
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
      saveSelected("en", voiceId);
      options.onVoiceSelected?.();
      return { ok: true, voice: { voiceId, displayName: name, source: "custom" } };
    },
    async select(voiceId) {
      const language = activeLanguage();
      const known = language === "en" && customRecords().some((record) => record.voiceId === voiceId)
        || packVoices(language).some((voice) => voice.voiceId === voiceId);
      if (!known) return { ok: false };
      saveSelected(language, voiceId);
      options.onVoiceSelected?.();
      return { ok: true, selectedVoiceId: voiceId };
    },
    async remove(voiceId) {
      const records = customRecords();
      if (!records.some((record) => record.voiceId === voiceId)) {
        const packed = LIVE_ENGINEER_CALLOUT_LANGUAGES.some((language) => packVoices(language).some((voice) => voice.voiceId === voiceId));
        return { ok: false, status: packed ? 400 : 404 };
      }
      await writeIndex(records.filter((record) => record.voiceId !== voiceId));
      await rm(customPath(voiceId), { force: true });
      return { ok: true };
    },
  };
}
