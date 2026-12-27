import { createHash } from "node:crypto";
import { lstat, open, rm, type FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import { replaceFile, syncDirectory } from "@raceiq/capture-formats/session/durable-directory";
import { readStoredFile } from "@raceiq/capture-formats/session/stored-file";

export const BUNDLE_TEMP_NAME = /\.bin\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.gz\.tmp$/;

async function writeFully(file: FileHandle, bytes: Uint8Array): Promise<void> {
  for (let written = 0; written < bytes.length;) {
    written += (await file.write(bytes, written, bytes.length - written)).bytesWritten;
  }
}

async function assertDecodesTo(path: string, byteLength: number, sha256: string): Promise<void> {
  const decodedHash = createHash("sha256");
  let decodedBytes = 0;
  for await (const chunk of readStoredFile(path)) {
    decodedHash.update(chunk);
    decodedBytes += chunk.length;
  }
  if (decodedBytes !== byteLength || decodedHash.digest("hex") !== sha256) {
    throw new Error("Compressed capture file does not decode to its source");
  }
}

/** Writes gzip members back to back into a new `tempPath`, flushes it and proves it decodes to `decoded`. */
export async function writeVerifiedGzipMembers(tempPath: string, members: readonly Uint8Array[], decoded: Uint8Array): Promise<void> {
  const temp = await open(tempPath, "wx");
  try {
    for (const member of members) await writeFully(temp, member);
    await temp.sync();
  } finally {
    await temp.close();
  }
  await assertDecodesTo(tempPath, decoded.length, createHash("sha256").update(decoded).digest("hex"));
}

/**
 * Gzips `path` into a new `tempPath`, proves it decodes to the source, and flushes it before `publish` renames it.
 * The temporary file never outlives the call.
 */
export async function withVerifiedGzip<T>(
  path: string,
  tempPath: string,
  publish: (sizes: { sourceBytes: number; compressedBytes: number }) => Promise<T>,
): Promise<T> {
  const sourceHash = createHash("sha256");
  let sourceBytes = 0;
  let compressedBytes = 0;
  try {
    const temp = await open(tempPath, "wx");
    try {
      const compressed = Bun.file(path).stream()
        .pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            sourceHash.update(chunk);
            sourceBytes += chunk.length;
            controller.enqueue(chunk);
          },
        }))
        .pipeThrough(new CompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
      for await (const chunk of compressed) {
        await writeFully(temp, chunk);
        compressedBytes += chunk.length;
      }
      await temp.sync();
    } finally {
      await temp.close();
    }
    await assertDecodesTo(tempPath, sourceBytes, sourceHash.digest("hex"));
    return await publish({ sourceBytes, compressedBytes });
  } finally {
    await rm(tempPath, { force: true }).catch((cleanupError) => {
      console.error(`[Compressor] Failed to remove temporary file ${tempPath}:`, cleanupError);
    });
  }
}

export async function fileIdentity(path: string): Promise<string> {
  const info = await lstat(path);
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}`;
}

/** Replaces a capture file with its gzip bytes under the same name; false when gzip would not shrink it. */
export async function gzipCaptureFileInPlace(path: string, byteLength: number): Promise<boolean> {
  const tempPath = `${path}.${crypto.randomUUID()}.gz.tmp`;
  const sourceIdentity = await fileIdentity(path);
  return withVerifiedGzip(path, tempPath, async ({ sourceBytes, compressedBytes }) => {
    if (sourceBytes !== byteLength || await fileIdentity(path) !== sourceIdentity) {
      throw new Error("Capture file changed during compression");
    }
    if (compressedBytes >= sourceBytes) return false;
    await replaceFile(tempPath, path);
    await syncDirectory(dirname(path));
    return true;
  });
}
