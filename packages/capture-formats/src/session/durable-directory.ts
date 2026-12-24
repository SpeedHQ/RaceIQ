import { open, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const WINDOWS_REPLACE_LOCK_CODES: Record<string, true> = { EPERM: true, EACCES: true, EBUSY: true };

/**
 * Atomically replace `path` with `temporary`.
 * Windows denies replacing a file while another handle (a concurrent reader)
 * has it open. Retry briefly instead of failing the publication; the previous
 * file stays intact until the rename succeeds. Other platforms never retry.
 */
export async function replaceFile(temporary: string, path: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { return await rename(temporary, path); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (process.platform !== "win32" || !WINDOWS_REPLACE_LOCK_CODES[code] || attempt >= 5) throw error;
      await delay(10 * 2 ** attempt);
    }
  }
}

/**
 * Flush directory entries where supported.
 * Windows rejects fsync on read-only directory handles. Callers still flush
 * writable file handles before publication; this cannot promise POSIX directory
 * durability on Windows. Opening paths and all other I/O failures remain fatal.
 */
export async function syncDirectory(directoryPath: string): Promise<void> {
  const directory = await open(directoryPath, "r");
  try {
    try {
      await directory.sync();
    } catch (error) {
      if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM" ||
          !(await directory.stat()).isDirectory()) throw error;
    }
  } finally { await directory.close(); }
}

/** Persist directory entries on platforms supporting directory fsync. */
export async function syncDirectoryTree(directoryPath: string): Promise<void> {
  // syncDirectory handles Windows' unsupported directory fsync while preserving
  // missing-path and regular-file errors. Do not bypass those checks here.
  let current = directoryPath;
  while (true) {
    await syncDirectory(current);
    const parent = dirname(current);
    if (parent === current) return;
    current = parent;
  }
}
