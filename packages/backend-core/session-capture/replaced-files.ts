import { unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { flushDatabaseToDisk } from "@raceiq/db";
import { isOwnedSessionRawFile } from "../db/session-queries";
import { loadReferencedCapturePaths, removeEmptyBundles } from "./cleanup";
import { withSessionCaptureMaintenanceLock } from "./maintenance-lock";
import { isRecordingOpen } from "./open-recordings";
import { recordingOwner, type ReplacedRecording } from "./recording-owner";
import { sessionHasWholeRecording } from "./recording-integrity";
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

/**
 * Deletes the files a session used before its recording was written again. They stay while the new recording is not
 * complete. Returns the ones that cannot be deleted yet.
 */
export function removeReplacedRecordingFiles({ sessionId, files }: ReplacedRecording): Promise<string[]> {
  return withSessionCaptureMaintenanceLock(async () => {
    const owned = files.filter(isOwnedSessionRawFile);
    // After a power cut the database could otherwise point to these files again.
    if (!await flushDatabaseToDisk()) return owned;
    if (!await sessionHasWholeRecording(sessionId)) {
      console.warn(`[RecordingPass] Session ${sessionId} keeps its old recording, because the new one is not complete`);
      return owned;
    }
    const used = await loadReferencedCapturePaths();
    const inUse: string[] = [];
    for (const path of owned) {
      // The folder is protected when its manifest cannot be read, because any of its files may be in use.
      const held = isRecordingOpen(path) || used.has(dirname(path));
      if (held || !used.has(path) && !await removeFile(path)) inUse.push(path);
    }
    await removeEmptyBundles(owned);
    return inUse;
  });
}

/** Deletes replaced files on the main thread once their readers are done. What stays locked is left to the regular cleanup. */
export function scheduleReplacedRecordingRemoval(replaced: ReplacedRecording): void {
  const owner = recordingOwner();
  if (owner) {
    owner.removeReplaced(replaced);
    return;
  }
  let { files } = replaced;
  let attempts = 0;
  const run = async (): Promise<void> => {
    if (isSessionActive()) {
      schedule(RETRY_MS);
      return;
    }
    files = await removeReplacedRecordingFiles({ sessionId: replaced.sessionId, files });
    if (files.length > 0 && ++attempts < MAX_ATTEMPTS) schedule(RETRY_MS);
  };
  const schedule = (delay: number): void => {
    setTimeout(() => void run().catch((error) => console.warn("[RecordingPass] Could not delete replaced files:", error)), delay).unref();
  };
  schedule(READER_GRACE_MS);
}
