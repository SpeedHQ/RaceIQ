import { unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { flushDatabaseToDisk } from "@raceiq/db";
import { loadReferencedCapturePaths, removeEmptyBundles } from "./cleanup";
import { withSessionCaptureMaintenanceLock } from "./maintenance-lock";
import { isRecordingOpen } from "./open-recordings";
import { isSessionActive } from "./session-activity";

/** Time for readers on other threads to finish with files they looked up before the switch. */
const READER_GRACE_MS = 10_000;
const RETRY_MS = 5_000;
const MAX_ATTEMPTS = 60;

async function removeFile(path: string): Promise<boolean> {
  try {
    await unlink(path);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/** Deletes files that no session uses any more. Returns the ones that cannot be deleted yet. */
export function removeReplacedRecordingFiles(paths: readonly string[]): Promise<string[]> {
  return withSessionCaptureMaintenanceLock(async () => {
    const used = await loadReferencedCapturePaths();
    // After a power cut the database could otherwise point to these files again.
    if (!await flushDatabaseToDisk()) return [...paths];
    const inUse: string[] = [];
    for (const path of paths) {
      // The folder is protected when its manifest cannot be read, because any of its files may be in use.
      const held = isRecordingOpen(path) || used.has(resolve(dirname(path)));
      if (held || !used.has(resolve(path)) && !await removeFile(path)) inUse.push(path);
    }
    await removeEmptyBundles(paths);
    return inUse;
  });
}

/** Deletes replaced files once their readers are done. What stays locked is left to the regular cleanup. */
export function scheduleReplacedRecordingRemoval(paths: readonly string[]): void {
  let waiting = paths;
  let attempts = 0;
  const run = async (): Promise<void> => {
    if (isSessionActive()) {
      schedule(RETRY_MS);
      return;
    }
    waiting = await removeReplacedRecordingFiles(waiting);
    if (waiting.length > 0 && ++attempts < MAX_ATTEMPTS) schedule(RETRY_MS);
  };
  const schedule = (delay: number): void => {
    setTimeout(() => void run().catch((error) => console.warn("[RecordingPass] Could not delete replaced files:", error)), delay).unref();
  };
  schedule(READER_GRACE_MS);
}
