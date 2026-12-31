import { withSessionCaptureMaintenanceLock } from "./maintenance-lock";
import { hasPendingLayoutMigration } from "./layout-migration-journal";
import { recordingOwner, type RecordingLease } from "./recording-owner";
import { isSessionActive } from "./session-activity";
import { beginRecordingStorageImport, getRecordingStorageActivity, waitForOpponentIndexStorageOperation } from "./storage-activity";

const RECORDING_CHECK_MS = 50;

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

/** Null while a session records or recordings are being moved. A cleanup sweep is short, so it is waited for. */
export async function acquireRecordingLease(): Promise<RecordingLease | null> {
  const owner = recordingOwner();
  if (owner) return owner.acquireLease();
  if (await hasPendingLayoutMigration()) return null;
  while (getRecordingStorageActivity().sweeping) await waitForOpponentIndexStorageOperation();
  if (recordingsAreBusy()) return null;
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
