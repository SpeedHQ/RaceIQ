import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { downloadBoundedResponse, type VoicePackFetch } from "@raceiq/live-engineer/server/download";
import { sha256OfFile } from "@raceiq/live-engineer-core/engine-package";
import type { LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import type { VoiceChatModelId, VoiceChatModelStatus } from "@raceiq/shared/platform/voice-chat/protocol";
import { Effect, Fiber } from "effect";
import {
  SPEECH_MODEL_FILES,
  SPEECH_MODEL_RELEASE_BASE,
  SPEECH_MODELS,
  SPEECH_RUNTIME_RELEASE_BASE,
  SPEECH_RUNTIME_VERSION,
  VAD_ASSET,
  speechModelFor,
  speechModelPaths,
  speechRuntimeFor,
  speechRuntimePath,
  type SpeechAsset,
  type SpeechModelPaths,
  type SpeechRuntimePackage,
} from "./models";
import { discard, hasSize, installDirectory, isComplete, isIntact, readManifest, writeManifest } from "./speech-files";
import { SPEECH_RUNTIME_NOTICE } from "./runtime-notice";

const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;
const STALL_TIMEOUT_MS = 60_000;
const STAGE_PREFIX = ".stage-";

interface SpeechModelServiceOptions {
  root: string;
  language: () => LiveEngineerCalloutLanguage;
  releaseBase?: string;
  runtimeReleaseBase?: string;
  fetchImpl?: VoicePackFetch;
  runtime?: SpeechRuntimePackage[] | null;
  models?: typeof SPEECH_MODELS;
  vad?: SpeechAsset;
  /** Longest wait for the next bytes of a download. */
  stallTimeoutMs?: number;
}

export interface SpeechModelService {
  status(): VoiceChatModelStatus;
  /** Starts or retries the download of whatever the current language lacks, without waiting for it. */
  install(): VoiceChatModelStatus;
  installed(): SpeechModelPaths | null;
  /** Installs the runtime alone and returns its directory. */
  installRuntime(): Promise<string>;
  /** After a load failure: removes files that no longer match what was installed, so install() replaces them. */
  repair(): Promise<void>;
  settled(): Promise<void>;
}

const attempt = <T>(run: (signal: AbortSignal) => Promise<T>) =>
  Effect.tryPromise({ try: run, catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))) });

export function createSpeechModelService(options: SpeechModelServiceOptions): SpeechModelService {
  const { root, language } = options;
  const releaseBase = options.releaseBase ?? SPEECH_MODEL_RELEASE_BASE;
  const runtimeReleaseBase = options.runtimeReleaseBase ?? SPEECH_RUNTIME_RELEASE_BASE;
  const fetchImpl = options.fetchImpl ?? fetch;
  const runtime = options.runtime !== undefined ? options.runtime : speechRuntimeFor();
  const models = options.models ?? SPEECH_MODELS;
  const vad = options.vad ?? VAD_ASSET;
  const stallTimeoutMs = options.stallTimeoutMs ?? STALL_TIMEOUT_MS;
  const runtimePath = speechRuntimePath(root);
  const installing = new Set<VoiceChatModelId>();
  const errors = new Map<VoiceChatModelId, string>();
  const received = new Map<string, number>();
  /** Archive bytes to download and unpack, and what is done of them, for the running install. */
  const work = { total: 0, unpacked: 0, stage: "downloading" as "downloading" | "unpacking" };
  let queue = Promise.resolve();

  const hasRuntime = () => isComplete(runtimePath);
  const hasModelFiles = (model: VoiceChatModelId) => isComplete(join(root, model), SPEECH_MODEL_FILES);
  const hasVad = () => hasSize(speechModelPaths(root, "parakeet-110m").vad, vad.bytes);
  const isInstalled = (model: VoiceChatModelId) => hasRuntime() && hasVad() && hasModelFiles(model);

  function missingFiles(model: VoiceChatModelId): { name: string; bytes: number }[] {
    const missing: { name: string; bytes: number }[] = [];
    if (!hasRuntime()) missing.push(...(runtime ?? []).map((item) => ({ name: item.package, bytes: item.bytes })));
    if (!hasVad()) missing.push(vad);
    if (!hasModelFiles(model)) missing.push(models[model]);
    return missing;
  }
  const downloadBytes = (model: VoiceChatModelId) =>
    missingFiles(model).reduce((total, item) => total + Math.max(0, item.bytes - (received.get(item.name) ?? 0)), 0);

  function startWork(model: VoiceChatModelId): void {
    work.total = missingFiles(model).reduce((total, item) => total + item.bytes * (item.name === vad.name ? 1 : 2), 0);
    work.unpacked = 0;
    work.stage = "downloading";
  }
  function progress(): NonNullable<VoiceChatModelStatus["progress"]> {
    const done = [...received.values()].reduce((total, bytes) => total + bytes, work.unpacked);
    // Files are still checked and moved into place after the last byte is unpacked.
    return { stage: work.stage, percent: work.total ? Math.min(99, Math.floor((done / work.total) * 100)) : 0 };
  }

  const download = (url: string, name: string, asset: { sha256: string; bytes: number }, path: string) =>
    attempt(async (signal) => {
      work.stage = "downloading";
      // One controller instead of AbortSignal.any, whose signal can be collected while a silent download waits on it.
      const controller = new AbortController();
      const cancel = () => controller.abort(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      const startedAt = performance.now();
      let progressAt = startedAt;
      const watchdog = Effect.runFork(
        Effect.gen(function* () {
          for (;;) {
            const now = performance.now();
            const remaining = Math.min(progressAt + stallTimeoutMs, startedAt + DOWNLOAD_TIMEOUT_MS) - now;
            if (remaining <= 0) break;
            yield* Effect.sleep(remaining);
          }
          controller.abort(new Error(`Speech download of ${name} stalled`));
        }),
      );
      try {
        const response = await fetchImpl(url, { signal: controller.signal });
        if (!response.ok) throw new Error(`Speech download of ${name} failed (${response.status})`);
        const body = response.body?.pipeThrough(new TransformStream(), { signal: controller.signal });
        await downloadBoundedResponse(new Response(body, response), path, (bytes) => {
          progressAt = performance.now();
          received.set(name, bytes);
        }, asset.bytes);
      } finally {
        signal.removeEventListener("abort", cancel);
        Effect.runFork(Fiber.interrupt(watchdog));
      }
      if ((await sha256OfFile(path)) !== asset.sha256) throw new Error(`Speech download of ${name} failed its SHA-256 check`);
    });

  const extract = (archive: string, destination: string) =>
    attempt(async (signal) => {
      work.stage = "unpacking";
      await mkdir(destination, { recursive: true });
      // Git for Windows puts a GNU tar on PATH that reads "C:" as a remote host.
      const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
      const contents = Bun.file(archive).stream().pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          work.unpacked += chunk.byteLength;
          controller.enqueue(chunk);
        },
      }));
      const child = Bun.spawn([tar, archive.endsWith(".bz2") ? "-xjf" : "-xzf", "-", "-C", destination], { stdin: contents, stdout: "ignore", stderr: "pipe", signal, windowsHide: true });
      const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
      if (code !== 0) throw new Error(`Speech download extraction failed: ${stderr.trim() || `tar exited ${code}`}`);
    });

  const staged = <A>(use: (staging: string) => Effect.Effect<A, Error>) =>
    Effect.acquireUseRelease(
      attempt(async () => {
        await mkdir(root, { recursive: true });
        for (const entry of await readdir(root)) {
          if (entry.startsWith(STAGE_PREFIX)) await rm(join(root, entry), { recursive: true, force: true });
        }
        return mkdtemp(join(root, STAGE_PREFIX));
      }),
      use,
      (staging) => Effect.ignore(attempt(() => rm(staging, { recursive: true, force: true }))),
    );

  const ensureRuntime = (staging: string) =>
    Effect.gen(function* () {
      if (hasRuntime()) return;
      if (!runtime) return yield* Effect.fail(new Error("Voice chat has no speech runtime for this platform"));
      const assembled = join(staging, "runtime");
      for (const item of runtime) {
        const archive = join(staging, `${item.package}.tgz`);
        yield* download(`${runtimeReleaseBase}/${item.package}/-/${item.package}-${SPEECH_RUNTIME_VERSION}.tgz`, item.package, item, archive);
        const unpacked = join(staging, item.package);
        yield* extract(archive, unpacked);
        yield* attempt(async () => {
          await mkdir(join(assembled, "node_modules"), { recursive: true });
          await rename(join(unpacked, "package"), join(assembled, "node_modules", item.package));
        });
      }
      yield* attempt(async () => {
        await writeFile(join(assembled, "NOTICES.txt"), SPEECH_RUNTIME_NOTICE);
        await writeManifest(assembled);
        const versions = dirname(runtimePath);
        await mkdir(versions, { recursive: true });
        // Versions left by an earlier app release are never loaded again.
        for (const entry of await readdir(versions)) {
          if (entry !== basename(runtimePath)) await rm(join(versions, entry), { recursive: true, force: true }).catch(() => {});
        }
        await installDirectory(assembled, runtimePath);
      });
    });

  const ensureModel = (model: VoiceChatModelId, staging: string) =>
    Effect.gen(function* () {
      const paths = speechModelPaths(root, model);
      if (!hasVad()) {
        yield* download(`${releaseBase}/${vad.name}`, vad.name, vad, join(staging, vad.name));
        yield* attempt(() => rename(join(staging, vad.name), paths.vad));
      }
      if (hasModelFiles(model)) return;
      const asset = models[model];
      const archive = join(staging, asset.name);
      yield* download(`${releaseBase}/${asset.name}`, asset.name, asset, archive);
      yield* extract(archive, staging);
      yield* attempt(async () => {
        const extracted = join(staging, asset.directory);
        const missing = SPEECH_MODEL_FILES.find((file) => !existsSync(join(extracted, file)));
        if (missing) throw new Error(`Speech model archive has no ${missing}`);
        await rm(join(extracted, "test_wavs"), { recursive: true, force: true });
        await writeFile(join(extracted, "ATTRIBUTION.txt"), `${asset.attribution}\n`);
        await writeManifest(extracted);
        await installDirectory(extracted, paths.directory);
      });
    });

  // One at a time: installs share the runtime and voice detector and clear each other's staging directories.
  function enqueue(program: Effect.Effect<void, Error>): Promise<void> {
    const result = queue.then(() => Effect.runPromise(program.pipe(Effect.ensuring(Effect.sync(() => received.clear())))));
    queue = result.catch(() => {});
    return result;
  }

  async function discardDamagedDetector(model: VoiceChatModelId): Promise<string[]> {
    const path = speechModelPaths(root, model).vad;
    if (!existsSync(path) || (await isIntact(path, vad))) return [];
    await discard(path);
    return [vad.name];
  }

  async function discardDamagedFiles(directory: string): Promise<string[]> {
    const damaged: string[] = [];
    for (const [name, file] of Object.entries(readManifest(directory) ?? {})) {
      const path = join(directory, name);
      if (!existsSync(path) || (await isIntact(path, file))) continue;
      await discard(path);
      damaged.push(name);
    }
    return damaged;
  }

  async function repair(): Promise<void> {
    const model = speechModelFor(language());
    // A running install replaces the files itself.
    if (installing.size > 0) return;
    const damaged = await discardDamagedDetector(model);
    const modelPath = join(root, model);
    for (const directory of [modelPath, runtimePath]) damaged.push(...await discardDamagedFiles(directory));
    // A vocabulary generated at load is outside the manifest; dropping it lets the next load rebuild it.
    if (!readManifest(modelPath)?.["bpe.vocab"]) await discard(join(modelPath, "bpe.vocab"));
    if (!isInstalled(model)) errors.set(model, `Speech files were damaged or incomplete${damaged.length ? ` (${damaged.join(", ")})` : ""}. Install again to repair them.`);
  }

  function status(): VoiceChatModelStatus {
    const current = language();
    const model = speechModelFor(current);
    const base = { language: current, model };
    if (!runtime) return { ...base, state: "unsupported", downloadBytes: 0 };
    const remaining = downloadBytes(model);
    if (installing.has(model)) return { ...base, state: "installing", downloadBytes: remaining, progress: progress() };
    if (isInstalled(model)) return { ...base, state: "installed", downloadBytes: 0 };
    const error = errors.get(model);
    return { ...base, state: "missing", downloadBytes: remaining, ...(error ? { error } : {}) };
  }

  return {
    status,
    repair,
    install() {
      const model = speechModelFor(language());
      if (runtime && !installing.has(model) && !isInstalled(model)) {
        installing.add(model);
        errors.delete(model);
        void enqueue(staged((staging) => Effect.sync(() => startWork(model)).pipe(Effect.andThen(ensureRuntime(staging)), Effect.andThen(ensureModel(model, staging)))))
          .catch((error: unknown) => { errors.set(model, error instanceof Error ? error.message : String(error)); })
          .finally(() => { installing.delete(model); });
      }
      return status();
    },
    installed() {
      const model = speechModelFor(language());
      return runtime && !installing.has(model) && isInstalled(model) ? speechModelPaths(root, model) : null;
    },
    async installRuntime() {
      await enqueue(staged(ensureRuntime));
      return runtimePath;
    },
    // Lets install()'s own error handling run before callers look at the status.
    settled: () => queue.then(() => Bun.sleep(0)),
  };
}
