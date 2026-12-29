import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

/** Written beside the parts of a recording that failed, so they can still be recovered. */
const CAPTURE_FAILURE_FILE = "capture-failure.json";

export function captureFailurePath(captureFile: string): string {
  return join(dirname(captureFile), CAPTURE_FAILURE_FILE);
}

export function hasCaptureFailure(captureFile: string): boolean {
  return existsSync(captureFailurePath(captureFile));
}

/** Gives up the recovery, so cleanup can remove the leftover parts. */
export function removeCaptureFailure(captureFile: string): void {
  rmSync(captureFailurePath(captureFile), { force: true });
}
