import { createHash } from "node:crypto";
import { lstat, open, rm } from "node:fs/promises";
import { readStoredFile } from "@raceiq/capture-formats/session/stored-file";
import { writeFully } from "@raceiq/capture-formats/session/zstd-writer";

/** Runs in `finally` blocks, where throwing would hide the first error. The next pass removes what stays behind. */
export async function removeTemporaryFile(tempPath: string): Promise<void> {
  await rm(tempPath, { force: true }).catch((error) => {
    console.error(`[Compressor] Failed to remove temporary file ${tempPath}:`, error);
  });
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
    await removeTemporaryFile(tempPath);
  }
}

export async function fileIdentity(path: string): Promise<string> {
  const info = await lstat(path);
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}`;
}
