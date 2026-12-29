import { renameSync } from "node:fs";
import { mkdir, mkdtemp, open, rm, writeFile, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AssetPack } from "@raceiq/shared/platform/runtime/asset-packs";
import type { GamePackError } from "@raceiq/shared/platform/runtime/version-info";
import { Data, Effect, Schedule } from "effect";
import { unzipBounded } from "../../archive/bounded-unzip";

export const STAGE_PREFIX = ".stage-";
const RESPONSE_TIMEOUT_MS = 30_000;
const IDLE_TIMEOUT_MS = 60_000;
const FIRST_RETRY_DELAY_MS = 2_000;
const RETRIES = 2;
/** Virus scanners briefly hold files that were just written. */
const RENAME_RETRIES = 5;
const WRITE_CONCURRENCY = 16;

export type AssetPackFetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

class PackInstallError extends Data.TaggedError("PackInstallError")<{ reason: GamePackError; cause: unknown }> {}

interface PackInstallOptions {
  /** The asset pack folder; the stage folder lives here too, so the final rename stays on one volume. */
  root: string;
  baseUrl: string;
  version: string;
  isWanted(): boolean;
  /** Runs in the same step as the final rename, so no interruption can separate them. */
  onInstalled(): void;
  onProgress(receivedBytes: number): void;
  fetchImpl: AssetPackFetch;
  responseTimeoutMs?: number;
  idleTimeoutMs?: number;
  firstRetryDelayMs?: number;
}

const attempt = <T>(reason: GamePackError, run: () => Promise<T>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new PackInstallError({ reason, cause }) });

const fail = (reason: GamePackError, message: string) => Effect.fail(new PackInstallError({ reason, cause: new Error(message) }));

export const removeTree = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

async function writeAll(file: FileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < chunk.byteLength) offset += (await file.write(chunk, offset)).bytesWritten;
}

/** Only relative paths below the three pack folders may be written. */
function isPackEntryPath(name: string): boolean {
  return /^(data|public|borrowed)\//.test(name)
    && !/[\\:]/.test(name)
    && name.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

const receive = (pack: AssetPack, body: ReadableStream<Uint8Array>, path: string, options: PackInstallOptions) =>
  Effect.acquireUseRelease(
    attempt("disk", () => open(path, "w")),
    (file) => Effect.gen(function* () {
      const reader = body.getReader();
      const hash = new Bun.CryptoHasher("sha256");
      let received = 0;
      for (;;) {
        const chunk = yield* attempt("network", () => reader.read()).pipe(Effect.timeoutOrElse({
          duration: options.idleTimeoutMs ?? IDLE_TIMEOUT_MS,
          orElse: () => fail("network", `${pack.file} stalled`),
        }));
        if (chunk.done) break;
        received += chunk.value.byteLength;
        if (received > pack.bytes) return yield* fail("invalid-archive", `${pack.file} is larger than ${pack.bytes} bytes`);
        hash.update(chunk.value);
        yield* attempt("disk", () => writeAll(file, chunk.value));
        options.onProgress(received);
      }
      if (received !== pack.bytes) return yield* fail("invalid-archive", `${pack.file} has ${received} of ${pack.bytes} bytes`);
      if (hash.digest("hex") !== pack.sha256) return yield* fail("invalid-archive", `${pack.file} failed its SHA-256 check`);
    }),
    (file) => Effect.ignore(attempt("disk", () => file.close())),
  );

const download = (pack: AssetPack, path: string, options: PackInstallOptions) =>
  Effect.acquireUseRelease(
    Effect.sync(() => new AbortController()),
    (controller) => Effect.gen(function* () {
      options.onProgress(0);
      const response = yield* attempt("network", () => options.fetchImpl(`${options.baseUrl}/${pack.file}`, { signal: controller.signal })).pipe(
        Effect.timeoutOrElse({
          duration: options.responseTimeoutMs ?? RESPONSE_TIMEOUT_MS,
          orElse: () => fail("network", `${pack.file} got no response`),
        }),
      );
      if (response.status === 404) return yield* fail("not-found", `The release has no ${pack.file}`);
      if (response.status !== 200 || !response.body) return yield* fail("network", `${pack.file} failed (${response.status})`);
      yield* receive(pack, response.body, path, options);
    }),
    (controller) => Effect.sync(() => controller.abort()),
  ).pipe(Effect.retry({
    times: RETRIES,
    schedule: Schedule.exponential(options.firstRetryDelayMs ?? FIRST_RETRY_DELAY_MS),
    while: (error) => error.reason === "network",
  }));

/** Uninterruptible: a write that outlives its interruption would block the removal of the stage folder. */
const extract = (pack: AssetPack, archive: string, destination: string) => Effect.gen(function* () {
  const bytes = yield* attempt("disk", () => Bun.file(archive).bytes());
  const entries = yield* attempt("invalid-archive", () => unzipBounded(bytes, {
    maxArchiveBytes: pack.bytes,
    maxEntries: pack.entries,
    maxEntryBytes: pack.unpackedBytes,
    maxTotalBytes: pack.unpackedBytes,
  }));
  const names = Object.keys(entries);
  const unsafe = names.find((name) => !isPackEntryPath(name));
  if (unsafe !== undefined) return yield* fail("invalid-archive", `${pack.file} has an entry outside the pack folders: ${JSON.stringify(unsafe)}`);
  if (names.length !== pack.entries) return yield* fail("invalid-archive", `${pack.file} has ${names.length} of ${pack.entries} files`);
  const folders = new Set(names.map((name) => dirname(join(destination, name))));
  yield* Effect.forEach(folders, (folder) => attempt("disk", () => mkdir(folder, { recursive: true })), { discard: true });
  yield* Effect.forEach(names, (name) => attempt("disk", () => writeFile(join(destination, name), entries[name]!)), { concurrency: WRITE_CONCURRENCY, discard: true });
}).pipe(Effect.uninterruptible);

/** Synchronous, so nothing can hide the game between the check and the rename. */
const publish = (staged: string, destination: string, { isWanted, onInstalled }: PackInstallOptions) => Effect.try({
  try: () => {
    if (!isWanted()) return;
    renameSync(staged, destination);
    onInstalled();
  },
  catch: (cause) => new PackInstallError({ reason: "disk", cause }),
}).pipe(Effect.retry({ times: RENAME_RETRIES, schedule: Schedule.exponential("50 millis") }));

/**
 * Downloads, checks and extracts one pack in a stage folder, then renames it into place.
 * Interrupting it aborts the download and removes the stage folder. Nothing is installed when the game stopped being wanted.
 */
export const installPack = (pack: AssetPack, options: PackInstallOptions): Effect.Effect<void, PackInstallError> =>
  Effect.acquireUseRelease(
    attempt("disk", async () => {
      await mkdir(options.root, { recursive: true });
      return mkdtemp(join(options.root, STAGE_PREFIX));
    }),
    (stage) => Effect.gen(function* () {
      const archive = join(stage, pack.file);
      const content = join(stage, "content");
      yield* download(pack, archive, options);
      yield* extract(pack, archive, content);
      const gameFolder = join(options.root, pack.gameId);
      yield* attempt("disk", () => mkdir(gameFolder, { recursive: true }));
      yield* publish(content, join(gameFolder, options.version), options);
    }),
    (stage) => Effect.ignore(attempt("disk", () => removeTree(stage))),
  );
