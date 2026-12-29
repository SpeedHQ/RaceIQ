import { withSessionCaptureMaintenanceLock } from "./maintenance-lock";
import { hasPendingLayoutMigration } from "./layout-migration-journal";
import { isSessionActive } from "./session-activity";
import { beginRecordingStorageImport, getRecordingStorageActivity } from "./storage-activity";

const RECORDING_CHECK_MS = 50;

/** Sole use of the stored recordings. The signal aborts as soon as a new recording starts. */
export interface RecordingLease {
  readonly signal: AbortSignal;
  release(): void;
}

function recordingsAreBusy(): boolean {
  return isSessionActive() || getRecordingStorageActivity().relocating;
}

function holdMaintenanceLock(): Promise<() => void> {
  const granted = Promise.withResolvers<() => void>();
  const released = Promise.withResolvers<void>();
  void withSessionCaptureMaintenanceLock(() => {
    granted.resolve(released.resolve);
    return released.promise;
  }).catch(granted.reject);
  return granted.promise;
}

/** Null while a session records or recordings are being moved. Call it on the thread that records. */
export async function acquireRecordingLease(): Promise<RecordingLease | null> {
  if (recordingsAreBusy() || await hasPendingLayoutMigration() || recordingsAreBusy()) return null;
  const endImport = beginRecordingStorageImport();
  const unlock = await holdMaintenanceLock().catch((error) => {
    endImport();
    throw error;
  });
  const controller = new AbortController();
  const poll = setInterval(() => {
    if (isSessionActive()) controller.abort(new Error("A session started recording"));
  }, RECORDING_CHECK_MS);
  const release = (): void => {
    clearInterval(poll);
    unlock();
    endImport();
  };
  if (isSessionActive()) {
    release();
    return null;
  }
  return { signal: controller.signal, release };
}
