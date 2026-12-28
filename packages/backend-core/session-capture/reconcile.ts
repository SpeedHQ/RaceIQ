import { getAllServerGames } from "@raceiq/game-sdk/games/registry";
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { selectStaleSessionRows } from "../db/session-queries";
import { logger } from "../runtime/logger";
import { RecordingIncompleteError, SessionRawFileMissingError, reprocessSession } from "./reprocess";
import type { ReprocessResult } from "./reprocess";
import { isSessionCaptureLive } from "./reprocess-stale";

const SESSION_PAGE_SIZE = 100;

export interface StaleSessionReplayError {
  sessionId: number;
  message: string;
}

export interface StaleSessionReplayResult {
  scanned: number;
  reprocessed: number;
  deferred: number;
  missingCapture: number;
  failed: number;
  unavailable: number;
  errors: StaleSessionReplayError[];
}

/**
 * Replay stale sessions once through the full pipeline, optionally bounded by the startup session ID.
 * Aborting lets the current session finish and leaves the rest stale for the next run.
 */
export async function replayStaleSessions(
  onReprocessed?: (reprocessed: ReprocessResult) => void,
  throughSessionId?: number,
  signal?: AbortSignal,
): Promise<StaleSessionReplayResult> {
  const result: StaleSessionReplayResult = {
    scanned: 0,
    reprocessed: 0,
    deferred: 0,
    missingCapture: 0,
    failed: 0,
    unavailable: 0,
    errors: [],
  };
  const games = getAllServerGames();
  const gameIds = games.map((game) => game.id);
  const detectorIds = [...new Set(games.map((game) =>
    game.createLapDetector({ db: new CapturingDbAdapter(), logger }).detectorId))];
  let afterId = 0;
  while (!signal?.aborted) {
    const page = await selectStaleSessionRows(detectorIds, gameIds, { afterId, limit: SESSION_PAGE_SIZE, throughSessionId });
    if (page.length === 0) break;
    for (const row of page) {
      if (signal?.aborted) return result;
      afterId = row.id;
      result.scanned++;
      await replayStaleSession(row, result, onReprocessed);
    }
    if (page.length < SESSION_PAGE_SIZE) break;
  }
  return result;
}

async function replayStaleSession(
  { id, lapDetectorVersion }: { id: number; lapDetectorVersion: string | null },
  result: StaleSessionReplayResult,
  onReprocessed?: (reprocessed: ReprocessResult) => void,
): Promise<void> {
  try {
    if (await isSessionCaptureLive(id)) {
      result.deferred++;
      return;
    }
    const reprocessed = await reprocessSession(id, { preserveCurrentStrategy: true });
    result.reprocessed++;
    onReprocessed?.(reprocessed);
  } catch (error) {
    recordReplayFailure(id, lapDetectorVersion, error, result);
  }
}

function recordReplayFailure(id: number, lapDetectorVersion: string | null, error: unknown, result: StaleSessionReplayResult): void {
  const message = error instanceof Error ? error.message : String(error);
  result.errors.push({ sessionId: id, message });
  // Sessions that already hold detected laps stay usable, so an unreplayable capture must not block startup.
  if (lapDetectorVersion !== null || error instanceof RecordingIncompleteError) {
    result.unavailable++;
    console.warn(`[SessionRepair] Session ${id} keeps its previous data: ${message}`);
  } else if (error instanceof SessionRawFileMissingError) {
    result.missingCapture++;
    console.warn(`[SessionRepair] Session ${id} missing capture: ${message}`);
  } else {
    result.failed++;
    console.error(`[SessionRepair] Session ${id} replay failed: ${message}`);
  }
}
