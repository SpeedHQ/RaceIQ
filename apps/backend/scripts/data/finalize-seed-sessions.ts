import type { GameId } from "@raceiq/shared/games/ids";
import { closeDb } from "@raceiq/db";
import { initDb } from "@raceiq/db/init";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { reconcileSessionResult } from "@raceiq/backend-core/race-results/reconcile";
import { processDashboardSession } from "@raceiq/backend-core/session-capture/dashboard-processor";
import { stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { initServerGameAdapters } from "../../src/games/init";

/** Reconciles race results and dashboard projections for freshly published seed sessions. */
export async function finalizeSeedSessions(gameId: GameId, sessionIds: readonly number[]): Promise<void> {
  for (const sessionId of sessionIds) {
    await reconcileSessionResult(sessionId, gameId);
    await processDashboardSession(sessionId);
  }
}

if (import.meta.main) {
  const [game, ...ids] = process.argv.slice(2);
  const sessionIds = ids.map(Number);
  if (!game || !sessionIds.length || sessionIds.some((id) => !Number.isInteger(id) || id < 1)) throw new Error("Expected game and seeded session ids");
  try {
    await initDb();
    initGameAdapters();
    initServerGameAdapters();
    await finalizeSeedSessions(game as GameId, sessionIds);
  } finally {
    stopMaintenanceTasks();
    closeDb();
  }
}
