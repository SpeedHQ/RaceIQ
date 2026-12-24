import { getRecordingDirectoryMoveStatus, type RecordingDirectoryMoveStatus } from "@raceiq/backend-core/session-capture/relocate-recordings";

/**
 * Real disk speed decides how long a move takes, so only the test's own timeout limits this wait.
 */
export async function settledRecordingDirectoryMove(): Promise<RecordingDirectoryMoveStatus> {
  while (getRecordingDirectoryMoveStatus().state === "moving") await Bun.sleep(10);
  return getRecordingDirectoryMoveStatus();
}
