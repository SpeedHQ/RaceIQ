/**
 * Active tuning session — a single in-memory id for this local, single-user app.
 *
 * Mirrors the module-toggle style of packages/backend-core/telemetry/live-pipeline.ts's
 * setLiveIssuesEnabled: plain
 * module-level state, no DB. When a experiment workspace is open the client
 * activates its id here; queries.ts::insertLap reads it and stamps every newly
 * recorded lap with that experiment_id. This decouples experiment
 * membership from the race (telemetry) sessionId, so a tuning session can span
 * many race sessions / stints on the same car+track.
 *
 * Only ever one session is active at a time (single user, one workspace open).
 */
let activeExperimentId: number | null = null;
const listeners = new Set<(id: number | null) => void>();

export function setActiveExperiment(id: number | null): void {
  activeExperimentId = id;
  for (const listener of listeners) listener(id);
}

export function subscribeActiveExperiment(listener: (id: number | null) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getActiveExperiment(): number | null {
  return activeExperimentId;
}
