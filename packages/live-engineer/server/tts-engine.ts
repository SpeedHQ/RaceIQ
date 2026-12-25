import { POCKET_TTS_LANGUAGE, type LiveEngineerCalloutLanguage, resolveCalloutLanguage, type LiveEngineerCalloutLanguageSetting } from "@raceiq/shared/platform/i18n/callout-languages";
import { createServer } from "node:net";
import { urgentPhrases } from "@raceiq/live-engineer-core/live-engineer-renderer";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { spokenText } from "./spoken-text";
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

type LiveEngineerTtsStream =
  | { ok: true; stream: ReadableStream<Uint8Array> }
  | { ok: false; error: "preempted" }
  | { ok: false; error: "unavailable"; reason: LiveEngineerTtsUnavailableReason; detail?: string };

export interface LiveEngineerTtsEngineOptions {
  loadSettings?: () => { pocketTtsPath: string; liveEngineerCalloutLanguage?: LiveEngineerCalloutLanguageSetting; language?: string };
  resolveInstalledVoice?: (language: LiveEngineerCalloutLanguage) => string | null;
  resolveOnPath?: (name: string) => string | null;
  resolveInstalledEngine?: () => string | null;
  startupTimeoutMs?: number;
  requestTimeoutMs?: number;
  firstChunkTimeoutMs?: number;
  stallTimeoutMs?: number;
  buildCommand?: (executable: string, args: string[]) => string[];
}

/** Follows the lines the engine synthesizes before they are needed. */
export interface PrewarmedSpeechListener {
  ready(text: string, wav: ArrayBuffer): void;
  /** The voice, language or engine changed, so earlier lines no longer apply. */
  cleared(): void;
}

export interface LiveEngineerTtsEngine {
  /** Reports the lines that are ready now, then every change. Listeners must not modify the audio. */
  subscribePrewarmed(listener: PrewarmedSpeechListener): () => void;
  status(): LiveEngineerTtsStatus;
  warm(): LiveEngineerTtsStatus;
  synthesize(text: string, signal?: AbortSignal): Promise<LiveEngineerTtsSynthesis>;
  synthesizeStream(text: string, signal: AbortSignal): Promise<LiveEngineerTtsStream>;
  stop(): void;
}

type Mode = { configured: string; voice: string | null; language: LiveEngineerCalloutLanguage };

type Session = {
  executable: string;
  proc: Bun.Subprocess;
  port: number;
  ready: Promise<boolean>;
  stopped: boolean;
};

const PROBE_INTERVAL_MS = 250;
const SYNTHESIS_CACHE_LIMIT = 128;
const WAV_MAGIC_BYTES = 12;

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
  return bytes.length >= WAV_MAGIC_BYTES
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
  const firstChunkTimeoutMs = options.firstChunkTimeoutMs ?? requestTimeoutMs;
  const stallTimeoutMs = options.stallTimeoutMs ?? 5_000;

  let chat: AbortController | null = null;
  let callouts = 0;
  let prewarmAbort = new AbortController();
  const idleWaiters: Array<() => void> = [];

  let session: Session | null = null;
  let failure: { reason: LiveEngineerTtsUnavailableReason; detail?: string } | null = null;
  let starting: Promise<void> | null = null;
  let lastConfigKey: string | null = null;
  let pinnedPhrases = new Set<string>();
  const synthesized = new Map<string, ArrayBuffer>();
  const pinned = new Map<string, ArrayBuffer>();
  const prewarmedListeners = new Set<PrewarmedSpeechListener>();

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

  const isCurrent = (target: Session) => session === target && !target.stopped;

  async function prewarm(target: Session): Promise<void> {
    for (const text of pinnedPhrases) {
      if (!isCurrent(target)) return;
      await prewarmPhrase(target, text);
    }
  }

  async function prewarmPhrase(target: Session, text: string): Promise<void> {
    while (!pinned.has(text) && isCurrent(target)) {
      if (chat || callouts) {
        await new Promise<void>((resolve) => idleWaiters.push(resolve));
        continue;
      }
      const { signal } = prewarmAbort;
      await render(text, reconcile(), signal);
      if (!signal.aborted) return;
    }
  }

  function wakeWhenIdle(): void {
    if (chat || callouts) return;
    for (const resolve of idleWaiters.splice(0)) resolve();
  }

  function yieldPrewarm(): void {
    prewarmAbort.abort();
    prewarmAbort = new AbortController();
  }

  function configKey(mode: Mode): string {
    return `${mode.configured}\n${resolveInstalledEngine() ?? ""}\n${mode.voice ?? ""}\n${mode.language}`;
  }

  function reconcile(): Mode {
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
      for (const listener of prewarmedListeners) listener.cleared();
      pinnedPhrases = new Set(urgentPhrases(language));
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

  function unavailable(error?: unknown): { ok: false; error: "unavailable"; reason: LiveEngineerTtsUnavailableReason; detail?: string } {
    const detail = error instanceof Error ? error.message : error ? String(error) : failure?.detail;
    return { ok: false, error: "unavailable", reason: failure?.reason ?? "start-failed", ...(detail ? { detail } : {}) };
  }

  async function readySession(mode: Mode): Promise<Session | null> {
    begin(mode.configured, mode.voice, mode.language);
    await starting;
    const active = session;
    return active && await active.ready ? active : null;
  }

  function requestSpeech(active: Session, text: string, signal: AbortSignal): Promise<Response> {
    const form = new FormData();
    form.set("text", text);
    return fetch(`http://127.0.0.1:${active.port}/tts`, { method: "POST", body: form, signal });
  }

  // Pocket TTS samples with an unseeded RNG and `serve` exposes no seed, so repeat
  // requests for one line drift in accent; replay the first take instead.
  function remember(text: string, mode: Mode, wav: ArrayBuffer): void {
    if (lastConfigKey !== configKey(mode)) return;
    if (pinnedPhrases.has(text)) {
      const kept = wav.slice(0);
      pinned.set(text, kept);
      for (const listener of prewarmedListeners) listener.ready(text, kept);
      return;
    }
    synthesized.set(text, wav.slice(0));
    if (synthesized.size > SYNTHESIS_CACHE_LIMIT) synthesized.delete(synthesized.keys().next().value!);
  }

  async function render(text: string, mode: Mode, cancel?: AbortSignal): Promise<LiveEngineerTtsSynthesis> {
    const active = await readySession(mode);
    if (!active) return unavailable();
    try {
      const timeout = AbortSignal.timeout(requestTimeoutMs);
      const response = await requestSpeech(active, text, cancel ? AbortSignal.any([timeout, cancel]) : timeout);
      if (!response.ok) {
        await response.body?.cancel();
        return { ok: false, error: "unavailable", reason: "start-failed", detail: `synthesis returned ${response.status}` };
      }
      const raw = await response.arrayBuffer();
      if (!isWav(new Uint8Array(raw))) return { ok: false, error: "unavailable", reason: "start-failed", detail: "engine returned non-WAV audio" };
      const wav = shouldSpeedUp(mode) ? stretchWavTempo(raw, NON_AUSSIE_EN_TEMPO) : raw;
      remember(text, mode, wav);
      return { ok: true, wav };
    } catch (error) {
      return unavailable(error);
    }
  }

  const engine: LiveEngineerTtsEngine = {
    subscribePrewarmed(listener) {
      prewarmedListeners.add(listener);
      for (const [text, wav] of pinned) listener.ready(text, wav);
      return () => { prewarmedListeners.delete(listener); };
    },
    status() {
      reconcile();
      return session || starting || failure ? currentStatus() : { state: "starting" };
    },
    warm() {
      const mode = reconcile();
      if (!session && !starting && (!failure || failure.reason === "executable-missing")) begin(mode.configured, mode.voice, mode.language);
      return currentStatus();
    },
    async synthesize(text, signal) {
      const mode = reconcile();
      const pinnedHit = pinned.get(text);
      if (pinnedHit) return { ok: true, wav: pinnedHit.slice(0) };
      const cached = synthesized.get(text);
      if (cached) {
        synthesized.delete(text);
        synthesized.set(text, cached);
        return { ok: true, wav: cached.slice(0) };
      }
      callouts++;
      chat?.abort();
      yieldPrewarm();
      try {
        return await render(text, mode, signal);
      } finally {
        callouts--;
        wakeWhenIdle();
      }
    },
    async synthesizeStream(text, signal) {
      const mode = reconcile();
      if (callouts) return { ok: false, error: "preempted" };
      // The client sends sentences in order, so an overlap means it abandoned the earlier one.
      chat?.abort();
      yieldPrewarm();
      const own = new AbortController();
      chat = own;
      const release = () => {
        if (chat !== own) return;
        chat = null;
        wakeWhenIdle();
      };
      const cancelled = AbortSignal.any([signal, own.signal]);
      const active = await readySession(mode);
      if (cancelled.aborted || !active) {
        release();
        return cancelled.aborted ? { ok: false, error: "preempted" } : unavailable();
      }

      const timedOut = new AbortController();
      const stopped = AbortSignal.any([cancelled, timedOut.signal]);
      const within = async <T>(ms: number, label: string, work: () => Promise<T>): Promise<T> => {
        const timer = setTimeout(() => timedOut.abort(new Error(label)), ms);
        try {
          return await work();
        } finally {
          clearTimeout(timer);
        }
      };
      try {
        const { reader, head } = await within(firstChunkTimeoutMs, "no audio from engine", async () => {
          const response = await requestSpeech(active, spokenText(text, mode.language), stopped);
          if (!response.ok || !response.body) {
            await response.body?.cancel();
            throw new Error(`synthesis returned ${response.status}`);
          }
          const reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let length = 0;
          while (length < WAV_MAGIC_BYTES) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            length += value.length;
          }
          const head = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks);
          if (!isWav(head)) {
            await reader.cancel();
            throw new Error("engine returned non-WAV audio");
          }
          return { reader, head };
        });
        stopped.throwIfAborted();

        let settled = false;
        let onAbort = () => {};
        const settle = () => {
          settled = true;
          cancelled.removeEventListener("abort", onAbort);
          release();
        };
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            onAbort = () => {
              settle();
              controller.error(new Error("speech stream aborted"));
            };
            cancelled.addEventListener("abort", onAbort, { once: true });
            controller.enqueue(head);
          },
          async pull(controller) {
            try {
              const { done, value } = await within(stallTimeoutMs, "engine stalled", () => reader.read());
              if (settled) return;
              stopped.throwIfAborted();
              if (!done) return controller.enqueue(value);
              settle();
              controller.close();
            } catch (error) {
              if (settled) return;
              settle();
              controller.error(error);
            }
          },
          cancel() {
            settle();
            own.abort();
          },
        });
        return { ok: true, stream };
      } catch (error) {
        release();
        if (cancelled.aborted) return { ok: false, error: "preempted" };
        return unavailable(error);
      }
    },
    stop() {
      chat?.abort();
      terminate(session);
      session = null;
      failure = null;
    },
  };
  return engine;
}
