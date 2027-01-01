import { createReadStream } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { dirname } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { replaceFile, syncDirectory } from "@raceiq/capture-formats/session/durable-directory";
import { detectStoredEncoding, readStoredEncoding, readStoredFile } from "@raceiq/capture-formats/session/stored-file";
import { cutStreamedPieces, writeFully, writeVerifiedZstd } from "@raceiq/capture-formats/session/zstd-writer";
import { fileIdentity, removeTemporaryFile } from "./gzip-swap";

/** Older versions left `.bin.<id>.gz.tmp` and `.bin.gz.<id>.tmp` files behind when they were stopped. */
export const CAPTURE_TEMP_NAME = /(?:\.bin(?:\.gz)?\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:gz|zst)|\.bin\.gz\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.tmp$/;

export function bundleTempPath(path: string): string {
  return `${path}.${crypto.randomUUID()}.zst.tmp`;
}

/** The file is damaged or does not decode to its recorded length, so converting it again cannot succeed. */
export class UnreadableCaptureError extends Error {}

class ConversionCancelled extends Error {}

/** Identities of files that cannot be converted or would not shrink, so later passes skip them. */
const keptFiles = new Set<string>();

export function keepFileAsIs(identity: string): void {
  keptFiles.add(identity);
}

export async function isKeptAsIs(path: string): Promise<boolean> {
  return keptFiles.has(await fileIdentity(path));
}

/** Codes such as `EIO` come from the file system; damaged data has none, or one that starts with `ERR_`. */
function isFileSystemError(error: unknown): boolean {
  const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
  return typeof code === "string" && /^E[A-Z0-9]+$/.test(code);
}

function asReadError(path: string, error: unknown): unknown {
  if (error instanceof ConversionCancelled || isFileSystemError(error)) return error;
  return new UnreadableCaptureError(`Capture file ${path} is damaged`, { cause: error });
}

/**
 * Decoded length of a file without a manifest. Gzip records it only modulo 2^32 and per member, so the file is decoded
 * once more, by another decoder than the one the conversion reads with.
 */
async function measureDecodedLength(path: string, onChunk: () => void): Promise<number> {
  if (await readStoredEncoding(path) !== "gzip") return (await lstat(path)).size;
  try {
    return await pipeline(createReadStream(path), createGunzip(), async (decoded: AsyncIterable<Uint8Array>) => {
      let byteLength = 0;
      for await (const chunk of decoded) {
        onChunk();
        byteLength += chunk.length;
      }
      return byteLength;
    });
  } catch (error) {
    throw asReadError(path, error);
  }
}

async function* readWholeCapture(path: string, byteLength: number): AsyncGenerator<Uint8Array> {
  let decodedBytes = 0;
  try {
    for await (const chunk of readStoredFile(path)) {
      decodedBytes += chunk.length;
      if (decodedBytes > byteLength) break;
      yield chunk;
    }
  } catch (error) {
    throw asReadError(path, error);
  }
  if (decodedBytes !== byteLength) throw new UnreadableCaptureError(`Capture file ${path} does not have its recorded ${byteLength} bytes`);
}

/** RaceIQ 0.29 does not know zstd, so after a downgrade it stores a zstd recording as gzip once more. */
async function holdsGzippedZstd(path: string): Promise<boolean> {
  if (await readStoredEncoding(path) !== "gzip") return false;
  try {
    for await (const chunk of readStoredFile(path)) return detectStoredEncoding(chunk) === "zstd";
    return false;
  } catch (error) {
    throw asReadError(path, error);
  }
}

/** Writes the zstd recording inside a gzip file to `tempPath`, and reads it back completely. */
async function unwrapZstd(path: string, tempPath: string, onChunk: () => void): Promise<void> {
  try {
    const file = await open(tempPath, "wx");
    try {
      for await (const chunk of readStoredFile(path)) {
        onChunk();
        await writeFully(file, chunk);
      }
      await file.sync();
    } finally {
      await file.close();
    }
    for await (const _piece of readStoredFile(tempPath)) onChunk();
  } catch (error) {
    throw asReadError(path, error);
  }
}

/**
 * Replaces a plain or gzipped capture file with its zstd bytes under the same name. `kept`: zstd would not shrink it.
 * `cancelled`: `isCancelled` became true, and nothing was changed. Rejects with `UnreadableCaptureError` when the file
 * does not decode to `byteLength` bytes. Null: no manifest records the length, and the file must decode completely.
 */
export async function zstdCaptureFileInPlace(path: string, byteLength: number | null, isCancelled: () => boolean): Promise<"replaced" | "kept" | "cancelled"> {
  const tempPath = bundleTempPath(path);
  const sourceIdentity = await fileIdentity(path);
  const stopWhenCancelled = (): void => {
    if (isCancelled()) throw new ConversionCancelled();
  };
  try {
    const { size } = await lstat(path);
    const unwraps = byteLength === null && await holdsGzippedZstd(path);
    let storedBytes = 0;
    if (unwraps) await unwrapZstd(path, tempPath, stopWhenCancelled);
    else {
      const decodedLength = byteLength ?? await measureDecodedLength(path, stopWhenCancelled);
      storedBytes = await writeVerifiedZstd(tempPath, decodedLength, cutStreamedPieces(readWholeCapture(path, decodedLength)), stopWhenCancelled);
    }
    stopWhenCancelled();
    if (await fileIdentity(path) !== sourceIdentity) throw new Error("Capture file changed during compression");
    if (storedBytes >= size) {
      keepFileAsIs(sourceIdentity);
      return "kept";
    }
    await replaceFile(tempPath, path);
    await syncDirectory(dirname(path));
    return "replaced";
  } catch (error) {
    if (error instanceof ConversionCancelled) return "cancelled";
    if (error instanceof UnreadableCaptureError) keepFileAsIs(sourceIdentity);
    throw error;
  } finally {
    await removeTemporaryFile(tempPath);
  }
}
