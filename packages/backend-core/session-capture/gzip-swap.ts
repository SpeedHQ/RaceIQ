import { lstat, rm } from "node:fs/promises";

/** Runs in `finally` blocks, where throwing would hide the first error. The next pass removes what stays behind. */
export async function removeTemporaryFile(tempPath: string): Promise<void> {
  await rm(tempPath, { force: true }).catch((error) => {
    console.error(`[Compressor] Failed to remove temporary file ${tempPath}:`, error);
  });
}

export async function fileIdentity(path: string): Promise<string> {
  const info = await lstat(path);
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}`;
}
