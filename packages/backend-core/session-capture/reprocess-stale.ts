import { getAllServerGames } from "@raceiq/game-sdk/games/registry";
import { readDb } from "@raceiq/db";
import { liveCaptures, strategyStints } from "@raceiq/db/schema";
import { and, eq } from "drizzle-orm";
import { countStaleSessions, getStaleSessions } from "../db/session-queries";
import { wsManager } from "../runtime/websocket-manager";
import { SessionSourceMutationActiveError } from "./source-mutation-activity";
import { reprocessSession, type ReprocessResult } from "./reprocess";

interface ReprocessStaleDependencies {
  getStaleSessions?: typeof getStaleSessions;
  countStaleSessions?: typeof countStaleSessions;
  reprocessSession?: typeof reprocessSession;
  isSessionCaptureLive?: (sessionId: number) => Promise<boolean>;
}

interface ReprocessStaleSummary {
  results: ReprocessResult[];
  failed: number[];
  deferred: number[];
}

interface StaleRun {
  promise: Promise<ReprocessStaleSummary>;
  listed: boolean;
}

const LIVE_CAPTURE_STATUSES = ["recording", "finalizing", "recovering"];

let active: StaleRun | null = null;
let followUp: Promise<ReprocessStaleSummary> | null = null;
let manualHold: { promise: Promise<void>; release: () => void } | null = null;

export async function isSessionCaptureLive(sessionId: number): Promise<boolean> {
  const [row, activeStint] = await Promise.all([
    readDb.select({ status: liveCaptures.status }).from(liveCaptures)
      .where(eq(liveCaptures.sessionId, sessionId)).get(),
    readDb.select({ id: strategyStints.id }).from(strategyStints)
      .where(and(eq(strategyStints.sessionId, sessionId), eq(strategyStints.status, "active"))).get(),
  ]);
  return activeStint !== undefined || (row !== undefined && LIVE_CAPTURE_STATUSES.includes(row.status));
}

/**
 * Re-detect laps for every session recorded with an older lap detector, publishing
 * progress as it goes. Runs never overlap: a caller arriving before the in-flight run
 * has chosen its sessions shares it; a later caller shares one follow-up run that
 * picks up sessions that became stale in the meantime.
 */
export function reprocessStaleSessions(detectorIds: string[], dependencies: ReprocessStaleDependencies = {}): Promise<ReprocessStaleSummary> {
  if (!active) {
    const state: StaleRun = { listed: false, promise: null as unknown as Promise<ReprocessStaleSummary> };
    state.promise = run(detectorIds, dependencies, () => { state.listed = true; }).finally(() => {
      if (active === state) active = null;
    });
    active = state;
    return state.promise;
  }
  if (!active.listed) return active.promise;
  followUp ??= active.promise.catch(() => undefined).then(() => {
    followUp = null;
    return reprocessStaleSessions(detectorIds, dependencies);
  });
  return followUp;
}

/** Defers manual reprocess requests until the startup job queue releases its hold. */
export function holdManualStaleReprocess(): () => void {
  if (manualHold) return manualHold.release;
  const { promise, resolve } = Promise.withResolvers<void>();
  const hold = {
    promise,
    release: () => {
      if (manualHold === hold) manualHold = null;
      resolve();
    },
  };
  manualHold = hold;
  return hold.release;
}

export async function reprocessStaleSessionsAfterStartup(detectorIds: string[], dependencies: ReprocessStaleDependencies = {}): Promise<ReprocessStaleSummary> {
  while (manualHold) await manualHold.promise;
  return reprocessStaleSessions(detectorIds, dependencies);
}

async function reprocessListedSession(id: number, dependencies: ReprocessStaleDependencies, summary: ReprocessStaleSummary): Promise<void> {
  try {
    if (await (dependencies.isSessionCaptureLive ?? isSessionCaptureLive)(id)) {
      summary.deferred.push(id);
      return;
    }
    const result = await (dependencies.reprocessSession ?? reprocessSession)(id);
    wsManager.broadcastNotification({ type: "lap-reprocessed", ...result });
    summary.results.push(result);
  } catch (error) {
    if (error instanceof SessionSourceMutationActiveError) {
      summary.deferred.push(id);
      return;
    }
    console.error(`[Reprocess] Session ${id} could not be reprocessed:`, error);
    summary.failed.push(id);
  }
}

async function run(detectorIds: string[], dependencies: ReprocessStaleDependencies, markListed: () => void): Promise<ReprocessStaleSummary> {
  const gameIds = getAllServerGames().map((adapter) => adapter.id);
  const staleIds = await (dependencies.getStaleSessions ?? getStaleSessions)(detectorIds, gameIds);
  markListed();
  const summary: ReprocessStaleSummary = { results: [], failed: [], deferred: [] };
  const total = staleIds.length;
  if (total > 0) {
    console.log(`[Reprocess] Re-detecting laps for ${total} session(s) recorded with an older lap detector`);
    wsManager.setLapReprocessProgress({ type: "lap-reprocess-progress", done: 0, total, failed: 0 });
  }
  for (const [index, id] of staleIds.entries()) {
    await reprocessListedSession(id, dependencies, summary);
    wsManager.setLapReprocessProgress({ type: "lap-reprocess-progress", done: index + 1, total, failed: summary.failed.length });
  }

  const remaining = await (dependencies.countStaleSessions ?? countStaleSessions)(detectorIds, gameIds);
  const stale = { type: "stale-lap-detection", sessionCount: remaining, currentVersion: detectorIds.join(",") };
  wsManager.setStaleSessionsNotification(remaining > 0 ? stale : null);
  wsManager.broadcastNotification(stale);
  return summary;
}
