import { renameSync } from "node:fs";
import { mkdir, mkdtemp, open, rm, writeFile, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gamePackArchiveName, type GamePackInfo } from "@raceiq/shared/platform/runtime/asset-packs";
import { Effect, Schedule } from "effect";
import { unzipBounded } from "../../archive/bounded-unzip";
import { attempt, fail, networkRetries, PackInstallError, releaseFileUrl, responseTimeout, type PackReleaseOptions } from "./release";

export const STAGE_PREFIX = ".stage-";
const IDLE_TIMEOUT_MS = 60_000;
/** Virus scanners briefly hold files that were just written. */
const RENAME_RETRIES = 5;
const WRITE_CONCURRENCY = 16;

interface PackInstallOptions extends PackReleaseOptions {
  /** The asset pack folder; the stage folder lives here too, so the final rename stays on one volume. */
  root: string;
  isWanted(): boolean;
  /** Runs in the same step as the final rename, so no interruption can separate them. */
  onInstalled(): void;
  onProgress(receivedBytes: number): void;
  idleTimeoutMs?: number;
}

export const removeTree = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

async function writeAll(file: FileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < chunk.byteLength) offset += (await file.write(chunk, offset)).bytesWritten;
}

const archiveName = (pack: GamePackInfo) => gamePackArchiveName(pack.gameId, pack.packageVersion);

/** Only lists at the top and relative paths below the pack folders may be written. */
function isPackEntryPath(name: string): boolean {
  return /^(?:[\w-]+\.(?:csv|json|md)$|(?:tracks|images|shared|borrowed)\/)/.test(name)
    && !/[\\:]/.test(name)
    && name.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

const receive = (pack: GamePackInfo, body: ReadableStream<Uint8Array>, path: string, options: PackInstallOptions) =>
  Effect.acquireUseRelease(
    attempt("disk", () => open(path, "w")),
    (target) => Effect.gen(function* () {
      const file = archiveName(pack);
      const reader = body.getReader();
      const hash = new Bun.CryptoHasher("sha256");
      let received = 0;
      for (;;) {
        const chunk = yield* attempt("network", () => reader.read()).pipe(Effect.timeoutOrElse({
          duration: options.idleTimeoutMs ?? IDLE_TIMEOUT_MS,
          orElse: () => fail("network", `${file} stalled`),
        }));
        if (chunk.done) break;
        received += chunk.value.byteLength;
        if (received > pack.bytes) return yield* fail("invalid-archive", `${file} is larger than ${pack.bytes} bytes`);
        hash.update(chunk.value);
        yield* attempt("disk", () => writeAll(target, chunk.value));
        options.onProgress(received);
      }
      if (received !== pack.bytes) return yield* fail("invalid-archive", `${file} has ${received} of ${pack.bytes} bytes`);
      if (hash.digest("hex") !== pack.sha256) return yield* fail("invalid-archive", `${file} failed its SHA-256 check`);
    }),
    (target) => Effect.ignore(attempt("disk", () => target.close())),
  );

const download = (pack: GamePackInfo, path: string, options: PackInstallOptions) =>
  Effect.acquireUseRelease(
    Effect.sync(() => new AbortController()),
    (controller) => Effect.gen(function* () {
      options.onProgress(0);
      const file = archiveName(pack);
      const response = yield* attempt("network", () => options.fetchImpl(releaseFileUrl(options, pack.packageVersion, file), { signal: controller.signal })).pipe(
        Effect.timeoutOrElse(responseTimeout(file, options)),
      );
      if (response.status === 404) return yield* fail("not-found", `The release has no ${file}`);
      if (response.status !== 200 || !response.body) return yield* fail("network", `${file} failed (${response.status})`);
      yield* receive(pack, response.body, path, options);
    }),
    (controller) => Effect.sync(() => controller.abort()),
  ).pipe(Effect.retry(networkRetries(options)));

/** Uninterruptible: a write that outlives its interruption would block the removal of the stage folder. */
const extract = (pack: GamePackInfo, archive: string, destination: string) => Effect.gen(function* () {
  const file = archiveName(pack);
  const bytes = yield* attempt("disk", () => Bun.file(archive).bytes());
  const entries = yield* attempt("invalid-archive", () => unzipBounded(bytes, {
    maxArchiveBytes: pack.bytes,
    maxEntries: pack.entries,
    maxEntryBytes: pack.unpackedBytes,
    maxTotalBytes: pack.unpackedBytes,
  }));
  const names = Object.keys(entries);
  const unsafe = names.find((name) => !isPackEntryPath(name));
  if (unsafe !== undefined) return yield* fail("invalid-archive", `${file} has an entry outside the pack folders: ${JSON.stringify(unsafe)}`);
  if (names.length !== pack.entries) return yield* fail("invalid-archive", `${file} has ${names.length} of ${pack.entries} files`);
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
export const installPack = (pack: GamePackInfo, options: PackInstallOptions): Effect.Effect<void, PackInstallError> =>
  Effect.acquireUseRelease(
    attempt("disk", async () => {
      await mkdir(options.root, { recursive: true });
      return mkdtemp(join(options.root, STAGE_PREFIX));
    }),
    (stage) => Effect.gen(function* () {
      const archive = join(stage, archiveName(pack));
      const content = join(stage, "content");
      yield* download(pack, archive, options);
      yield* extract(pack, archive, content);
      const gameFolder = join(options.root, pack.gameId);
      yield* attempt("disk", () => mkdir(gameFolder, { recursive: true }));
      yield* publish(content, join(gameFolder, pack.contentVersion), options);
    }),
    (stage) => Effect.ignore(attempt("disk", () => removeTree(stage))),
  );
