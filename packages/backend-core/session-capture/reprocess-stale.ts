import { getAllServerGames } from "@raceiq/game-sdk/games/registry";
import { countStaleSessions, getStaleSessions } from "../db/session-queries";
import { wsManager } from "../runtime/websocket-manager";
import { reprocessSession, type ReprocessResult } from "./reprocess";

export interface ReprocessStaleDependencies {
  getStaleSessions?: typeof getStaleSessions;
  countStaleSessions?: typeof countStaleSessions;
  reprocessSession?: typeof reprocessSession;
}

export interface ReprocessStaleSummary {
  results: ReprocessResult[];
  failed: number[];
}

let running: Promise<ReprocessStaleSummary> | null = null;

/**
 * Re-detect laps for every session recorded with an older lap detector, publishing
 * progress as it goes. Concurrent callers share the run already in flight.
 */
export function reprocessStaleSessions(detectorIds: string[], dependencies: ReprocessStaleDependencies = {}): Promise<ReprocessStaleSummary> {
  running ??= run(detectorIds, dependencies).finally(() => { running = null; });
  return running;
}

async function run(detectorIds: string[], dependencies: ReprocessStaleDependencies): Promise<ReprocessStaleSummary> {
  const gameIds = getAllServerGames().map((adapter) => adapter.id);
  const staleIds = await (dependencies.getStaleSessions ?? getStaleSessions)(detectorIds, gameIds);
  const results: ReprocessResult[] = [];
  const failed: number[] = [];
  const total = staleIds.length;
  if (total > 0) {
    console.log(`[Reprocess] Re-detecting laps for ${total} session(s) recorded with an older lap detector`);
    wsManager.setLapReprocessProgress({ type: "lap-reprocess-progress", done: 0, total, failed: 0 });
  }
  for (const [index, id] of staleIds.entries()) {
    try {
      const result = await (dependencies.reprocessSession ?? reprocessSession)(id);
      wsManager.broadcastNotification({ type: "lap-reprocessed", ...result });
      results.push(result);
    } catch (error) {
      console.error(`[Reprocess] Session ${id} could not be reprocessed:`, error);
      failed.push(id);
    }
    wsManager.setLapReprocessProgress({ type: "lap-reprocess-progress", done: index + 1, total, failed: failed.length });
  }

  const remaining = await (dependencies.countStaleSessions ?? countStaleSessions)(detectorIds, gameIds);
  const stale = { type: "stale-lap-detection", sessionCount: remaining, currentVersion: detectorIds.join(",") };
  wsManager.setStaleSessionsNotification(remaining > 0 ? stale : null);
  wsManager.broadcastNotification(stale);
  return { results, failed };
}
