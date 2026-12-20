import { POCKET_TTS_LANGUAGE, type LiveEngineerCalloutLanguage, resolveCalloutLanguage, type LiveEngineerCalloutLanguageSetting } from "@raceiq/shared/platform/i18n/callout-languages";
import { createServer } from "node:net";
import { SPOTTER_PHRASES } from "@raceiq/live-engineer-core/live-engineer-renderer";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { stretchWavTempo } from "./wav-time-stretch";
import { resolvePocketTtsExecutable } from "./pocket-tts-executable";

export type LiveEngineerTtsUnavailableReason = "executable-missing" | "start-failed" | "crashed";

export type LiveEngineerTtsStatus =
  | { state: "starting" }
  | { state: "ready" }
  | { state: "unavailable"; reason: LiveEngineerTtsUnavailableReason; detail?: string };

export type LiveEngineerTtsSynthesis =
  | { ok: true; wav: ArrayBuffer }
  | { ok: false; error: "unavailable"; reason: LiveEngineerTtsUnavailableReason; detail?: string };

export interface LiveEngineerTtsEngineOptions {
  loadSettings?: () => { pocketTtsPath: string; liveEngineerCalloutLanguage?: LiveEngineerCalloutLanguageSetting; language?: string };
  resolveInstalledVoice?: (language: LiveEngineerCalloutLanguage) => string | null;
  resolveOnPath?: (name: string) => string | null;
  resolveInstalledEngine?: () => string | null;
  startupTimeoutMs?: number;
  requestTimeoutMs?: number;
  buildCommand?: (executable: string, args: string[]) => string[];
  pinnedPhrases?: readonly string[];
}

export interface LiveEngineerTtsEngine {
  status(): LiveEngineerTtsStatus;
  warm(): LiveEngineerTtsStatus;
  synthesize(text: string): Promise<LiveEngineerTtsSynthesis>;
  stop(): void;
}

type Session = {
  executable: string;
  proc: Bun.Subprocess;
  port: number;
  ready: Promise<boolean>;
  stopped: boolean;
};

const PROBE_INTERVAL_MS = 250;
const SYNTHESIS_CACHE_LIMIT = 128;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error("No free port"))));
    });
  });
}

function isWav(bytes: Uint8Array): boolean {
  return bytes.length > 12
    && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF"
    && String.fromCharCode(...bytes.subarray(8, 12)) === "WAVE";
}

const AUSSIE_VOICE_ID = "aussie-short";
const NON_AUSSIE_EN_TEMPO = 1.15;

function shouldSpeedUp(mode: { voice: string | null; language: LiveEngineerCalloutLanguage }): boolean {
  if (mode.language !== "en") return false;
  const file = mode.voice?.split(/[\\/]/).pop() ?? "";
  return file.replace(/\.[^.]*$/, "") !== AUSSIE_VOICE_ID;
}

export function createLiveEngineerTtsEngine(options: LiveEngineerTtsEngineOptions = {}): LiveEngineerTtsEngine {
  const readSettings = options.loadSettings ?? loadSettings;
  const resolveInstalledVoice = options.resolveInstalledVoice ?? (() => null);
  const resolveOnPath = options.resolveOnPath ?? ((name: string) => Bun.which(name));
  const resolveInstalledEngine = options.resolveInstalledEngine ?? (() => null);
  const startupTimeoutMs = options.startupTimeoutMs ?? 20_000;
  const buildCommand = options.buildCommand ?? ((executable: string, args: string[]) => [executable, ...args]);
  const requestTimeoutMs = options.requestTimeoutMs ?? 15_000;

  let session: Session | null = null;
  let failure: { reason: LiveEngineerTtsUnavailableReason; detail?: string } | null = null;
  let starting: Promise<void> | null = null;
  let lastConfigKey: string | null = null;
  const pinnedPhrases = new Set(options.pinnedPhrases ?? SPOTTER_PHRASES);
  const synthesized = new Map<string, ArrayBuffer>();
  const pinned = new Map<string, ArrayBuffer>();

  async function probe(port: number, signal: AbortSignal): Promise<boolean> {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]) });
      await response.body?.cancel();
      return true;
    } catch {
      return false;
    }
  }

  function terminate(target: Session | null): void {
    if (!target || target.stopped) return;
    target.stopped = true;
    try { target.proc.kill(); } catch { }
  }

  async function launch(executable: string, voice: string | null, language: LiveEngineerCalloutLanguage): Promise<void> {
    const launchKey = lastConfigKey;
    const port = await freePort();
    if (lastConfigKey !== launchKey) return;
    const args = ["serve", "--host", "127.0.0.1", "--port", String(port), "--language", POCKET_TTS_LANGUAGE[language], ...(voice ? ["--default-voice", voice] : [])];
    const proc = Bun.spawn(buildCommand(executable, args), {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
    let stderrTail = "";
    void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of proc.stderr as ReadableStream<Uint8Array>) stderrTail = (stderrTail + decoder.decode(chunk, { stream: true })).slice(-4_000);
    })().catch(() => {});
    const next: Session = { executable, proc, port, ready: Promise.resolve(false), stopped: false };
    const exited = new AbortController();
    next.ready = (async () => {
      const deadline = Date.now() + startupTimeoutMs;
      while (!next.stopped && Date.now() < deadline) {
        if (await probe(port, exited.signal)) return !next.stopped;
        await Bun.sleep(PROBE_INTERVAL_MS);
      }
      return false;
    })();
    session = next;
    void proc.exited.then((code) => {
      exited.abort();
      if (next.stopped || session !== next) return;
      const wasReady = readyFlags.has(next);
      next.stopped = true;
      session = null;
      if (wasReady) failure = { reason: "crashed", detail: `exited with code ${code}` };
      else failure = { reason: "start-failed", detail: stderrTail.trim().split(/\r?\n/).pop() || `exited with code ${code}` };
    });
    void next.ready.then((ok) => {
      if (ok) {
        readyFlags.add(next);
        void prewarm(next);
      } else if (session === next && !next.stopped) {
        failure = { reason: "start-failed", detail: "startup timed out" };
        terminate(next);
        session = null;
      }
    });
  }

  const readyFlags = new WeakSet<Session>();

  async function prewarm(target: Session): Promise<void> {
    for (const text of pinnedPhrases) {
      if (session !== target || target.stopped) return;
      if (!pinned.has(text)) await engine.synthesize(text);
    }
  }

  function configKey(mode: { configured: string; voice: string | null; language: LiveEngineerCalloutLanguage }): string {
    return `${mode.configured}\n${resolveInstalledEngine() ?? ""}\n${mode.voice ?? ""}\n${mode.language}`;
  }

  function reconcile(): { configured: string; voice: string | null; language: LiveEngineerCalloutLanguage } {
    const settings = readSettings();
    const configured = settings.pocketTtsPath;
    const language = resolveCalloutLanguage(settings.liveEngineerCalloutLanguage ?? "default", settings.language ?? "en");
    const voice = resolveInstalledVoice(language);
    const key = configKey({ configured, voice, language });
    if (key !== lastConfigKey) {
      lastConfigKey = key;
      terminate(session);
      session = null;
      failure = null;
      synthesized.clear();
      pinned.clear();
    }
    return { configured, voice, language };
  }

  function currentStatus(): LiveEngineerTtsStatus {
    if (session) return readyFlags.has(session) ? { state: "ready" } : { state: "starting" };
    if (starting) return { state: "starting" };
    if (failure) return { state: "unavailable", ...failure };
    return { state: "starting" };
  }

  function begin(configured: string, voice: string | null, language: LiveEngineerCalloutLanguage): void {
    if (session || starting) return;
    const resolved = resolvePocketTtsExecutable(configured, resolveOnPath, resolveInstalledEngine);
    if (!("path" in resolved)) {
      failure = { reason: "executable-missing", detail: resolved.detail };
      return;
    }
    failure = null;
    starting = launch(resolved.path, voice, language)
      .catch((error: unknown) => {
        session = null;
        failure = { reason: "start-failed", detail: error instanceof Error ? error.message : String(error) };
      })
      .finally(() => { starting = null; });
  }

  const engine: LiveEngineerTtsEngine = {
    status() {
      reconcile();
      return session || starting || failure ? currentStatus() : { state: "starting" };
    },
    warm() {
      const mode = reconcile();
      if (!session && !starting && (!failure || failure.reason === "executable-missing")) begin(mode.configured, mode.voice, mode.language);
      return currentStatus();
    },
    async synthesize(text) {
      const mode = reconcile();
      const pinnedHit = pinned.get(text);
      if (pinnedHit) return { ok: true, wav: pinnedHit.slice(0) };
      const cached = synthesized.get(text);
      if (cached) {
        synthesized.delete(text);
        synthesized.set(text, cached);
        return { ok: true, wav: cached.slice(0) };
      }
      begin(mode.configured, mode.voice, mode.language);
      await starting;
      const active = session;
      const unavailable = (): LiveEngineerTtsSynthesis => ({
        ok: false,
        error: "unavailable",
        reason: failure?.reason ?? "start-failed",
        ...(failure?.detail ? { detail: failure.detail } : {}),
      });
      if (!active) return unavailable();
      if (!await active.ready) return unavailable();
      try {
        const form = new FormData();
        form.set("text", text);
        const response = await fetch(`http://127.0.0.1:${active.port}/tts`, {
          method: "POST",
          body: form,
          signal: AbortSignal.timeout(requestTimeoutMs),
        });
        if (!response.ok) {
          await response.body?.cancel();
          return { ok: false, error: "unavailable", reason: "start-failed", detail: `synthesis returned ${response.status}` };
        }
        const raw = await response.arrayBuffer();
        if (!isWav(new Uint8Array(raw))) return { ok: false, error: "unavailable", reason: "start-failed", detail: "engine returned non-WAV audio" };
        const wav = shouldSpeedUp(mode) ? stretchWavTempo(raw, NON_AUSSIE_EN_TEMPO) : raw;
        // Pocket TTS samples with an unseeded RNG and `serve` exposes no seed, so repeat
        // requests for one line drift in accent; replay the first take instead.
        if (lastConfigKey === configKey(mode)) {
          if (pinnedPhrases.has(text)) pinned.set(text, wav.slice(0));
          else {
            synthesized.set(text, wav.slice(0));
            if (synthesized.size > SYNTHESIS_CACHE_LIMIT) synthesized.delete(synthesized.keys().next().value!);
          }
        }
        return { ok: true, wav };
      } catch (error) {
        return { ok: false, error: "unavailable", reason: failure?.reason ?? "start-failed", detail: error instanceof Error ? error.message : String(error) };
      }
    },
    stop() {
      terminate(session);
      session = null;
      failure = null;
    },
  };
  return engine;
}
