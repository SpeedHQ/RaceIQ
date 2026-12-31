import { lstat } from "node:fs/promises";
import { dirname } from "node:path";
import { replaceFile, syncDirectory } from "@raceiq/capture-formats/session/durable-directory";
import { readStoredFile } from "@raceiq/capture-formats/session/stored-file";
import { cutStreamedPieces, writeVerifiedZstd } from "@raceiq/capture-formats/session/zstd-writer";
import { fileIdentity, removeTemporaryFile } from "./gzip-swap";

/** Older versions left `.gz.tmp` files behind when they were stopped. */
export const BUNDLE_TEMP_NAME = /\.bin\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:gz|zst)\.tmp$/;

export function bundleTempPath(path: string): string {
  return `${path}.${crypto.randomUUID()}.zst.tmp`;
}

/** The file does not decode to the length its manifest records, so converting it again cannot succeed. */
export class UnreadableCaptureError extends Error {}

class ConversionCancelled extends Error {}

/** Files that cannot be converted or would not shrink, by the identity they had, so later passes skip them. */
const keptFiles = new Map<string, string>();

export function keepFileAsIs(path: string, identity: string): void {
  keptFiles.set(path, identity);
}

export async function isKeptAsIs(path: string): Promise<boolean> {
  return keptFiles.has(path) && keptFiles.get(path) === await fileIdentity(path);
}

/** Codes such as `EIO` come from the file system; damaged data has none, or one that starts with `ERR_`. */
function isFileSystemError(error: unknown): boolean {
  const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
  return typeof code === "string" && /^E[A-Z0-9]+$/.test(code);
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
    if (isFileSystemError(error)) throw error;
    throw new UnreadableCaptureError(`Capture file ${path} is damaged`, { cause: error });
  }
  if (decodedBytes !== byteLength) throw new UnreadableCaptureError(`Capture file ${path} does not have the ${byteLength} bytes its manifest records`);
}

/**
 * Replaces a plain or gzipped capture file with its zstd bytes under the same name. `kept`: zstd would not shrink it.
 * `cancelled`: `isCancelled` became true, and nothing was changed. Rejects with `UnreadableCaptureError` when the file
 * does not decode to `byteLength` bytes.
 */
export async function zstdCaptureFileInPlace(path: string, byteLength: number, isCancelled: () => boolean): Promise<"replaced" | "kept" | "cancelled"> {
  const tempPath = bundleTempPath(path);
  const sourceIdentity = await fileIdentity(path);
  const stopWhenCancelled = (): void => {
    if (isCancelled()) throw new ConversionCancelled();
  };
  try {
    const { size } = await lstat(path);
    const storedBytes = await writeVerifiedZstd(tempPath, byteLength, cutStreamedPieces(readWholeCapture(path, byteLength)), stopWhenCancelled);
    stopWhenCancelled();
    if (await fileIdentity(path) !== sourceIdentity) throw new Error("Capture file changed during compression");
    if (storedBytes >= size) {
      keepFileAsIs(path, sourceIdentity);
      return "kept";
    }
    await replaceFile(tempPath, path);
    await syncDirectory(dirname(path));
    return "replaced";
  } catch (error) {
    if (error instanceof ConversionCancelled) return "cancelled";
    if (error instanceof UnreadableCaptureError) keepFileAsIs(path, sourceIdentity);
    throw error;
  } finally {
    await removeTemporaryFile(tempPath);
  }
}
