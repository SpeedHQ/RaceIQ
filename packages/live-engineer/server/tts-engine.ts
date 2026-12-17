import "./tts-assets";
import { existsSync } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { USER_DATA_DIR } from "@raceiq/runtime-config/paths";
import { loadSettings } from "@raceiq/runtime-config/settings";
import referenceVoiceAsset from "../assets/voices/aussie-short.safetensors" with { type: "file" };

export type LiveEngineerTtsUnavailableReason = "executable-missing" | "start-failed" | "crashed";

export type LiveEngineerTtsStatus =
  | { state: "disabled" }
  | { state: "starting" }
  | { state: "ready" }
  | { state: "unavailable"; reason: LiveEngineerTtsUnavailableReason; detail?: string };

export type LiveEngineerTtsSynthesis =
  | { ok: true; wav: ArrayBuffer }
  | { ok: false; error: "disabled" }
  | { ok: false; error: "unavailable"; reason: LiveEngineerTtsUnavailableReason; detail?: string };

export interface LiveEngineerTtsEngineOptions {
  loadSettings?: () => { raceEngineerVoice: "clips" | "live-tts"; pocketTtsPath: string };
  dataDir?: string;
  referenceVoiceSource?: string;
  resolveOnPath?: (name: string) => string | null;
  startupTimeoutMs?: number;
  requestTimeoutMs?: number;
  buildCommand?: (executable: string, args: string[]) => string[];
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

export function createLiveEngineerTtsEngine(options: LiveEngineerTtsEngineOptions = {}): LiveEngineerTtsEngine {
  const readSettings = options.loadSettings ?? loadSettings;
  const dataDir = options.dataDir ?? USER_DATA_DIR;
  const referenceSource = options.referenceVoiceSource ?? referenceVoiceAsset;
  const resolveOnPath = options.resolveOnPath ?? ((name: string) => Bun.which(name));
  const startupTimeoutMs = options.startupTimeoutMs ?? 20_000;
  const buildCommand = options.buildCommand ?? ((executable: string, args: string[]) => [executable, ...args]);
  const requestTimeoutMs = options.requestTimeoutMs ?? 15_000;

  let session: Session | null = null;
  let failure: { reason: LiveEngineerTtsUnavailableReason; detail?: string } | null = null;
  let starting: Promise<void> | null = null;
  let lastConfiguredPath: string | null = null;

  function resolveExecutable(configured: string): { path: string } | { detail: string } {
    const trimmed = configured.trim();
    if (trimmed) return existsSync(trimmed) ? { path: trimmed } : { detail: `${trimmed} does not exist` };
    const found = resolveOnPath("pocket-tts");
    return found ? { path: found } : { detail: "pocket-tts not found on PATH" };
  }

  async function materializeReferenceVoice(): Promise<string> {
    const directory = join(dataDir, "live-engineer", "tts");
    const source = Bun.file(referenceSource);
    const target = join(directory, "aussie-short.safetensors");
    const existing = await stat(target).catch(() => null);
    if (existing?.size !== source.size) {
      await mkdir(directory, { recursive: true });
      await writeFile(target, new Uint8Array(await source.arrayBuffer()));
    }
    return target;
  }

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

  async function launch(executable: string): Promise<void> {
    const voice = await materializeReferenceVoice();
    const port = await freePort();
    const proc = Bun.spawn(buildCommand(executable, ["serve", "--host", "127.0.0.1", "--port", String(port), "--default-voice", voice]), {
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
      if (ok) readyFlags.add(next);
      else if (session === next && !next.stopped) {
        failure = { reason: "start-failed", detail: "startup timed out" };
        terminate(next);
        session = null;
      }
    });
  }

  const readyFlags = new WeakSet<Session>();

  function reconcile(): { enabled: false } | { enabled: true; configured: string } {
    const settings = readSettings();
    if (settings.raceEngineerVoice !== "live-tts") {
      terminate(session);
      session = null;
      failure = null;
      lastConfiguredPath = null;
      return { enabled: false };
    }
    if (settings.pocketTtsPath !== lastConfiguredPath) {
      lastConfiguredPath = settings.pocketTtsPath;
      terminate(session);
      session = null;
      failure = null;
    }
    return { enabled: true, configured: settings.pocketTtsPath };
  }

  function currentStatus(): LiveEngineerTtsStatus {
    if (session) return readyFlags.has(session) ? { state: "ready" } : { state: "starting" };
    if (starting) return { state: "starting" };
    if (failure) return { state: "unavailable", ...failure };
    return { state: "starting" };
  }

  function begin(configured: string): void {
    if (session || starting) return;
    const resolved = resolveExecutable(configured);
    if (!("path" in resolved)) {
      failure = { reason: "executable-missing", detail: resolved.detail };
      return;
    }
    failure = null;
    starting = launch(resolved.path)
      .catch((error: unknown) => {
        session = null;
        failure = { reason: "start-failed", detail: error instanceof Error ? error.message : String(error) };
      })
      .finally(() => { starting = null; });
  }

  return {
    status() {
      const mode = reconcile();
      if (!mode.enabled) return { state: "disabled" };
      return session || starting || failure ? currentStatus() : { state: "starting" };
    },
    warm() {
      const mode = reconcile();
      if (!mode.enabled) return { state: "disabled" };
      if (!session && !starting && (!failure || failure.reason === "executable-missing")) begin(mode.configured);
      return currentStatus();
    },
    async synthesize(text) {
      const mode = reconcile();
      if (!mode.enabled) return { ok: false, error: "disabled" };
      begin(mode.configured);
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
        const wav = await response.arrayBuffer();
        if (!isWav(new Uint8Array(wav))) return { ok: false, error: "unavailable", reason: "start-failed", detail: "engine returned non-WAV audio" };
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
}
