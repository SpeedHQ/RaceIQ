import { runtime } from "@raceiq/e2e-support/config/runtime";
import Database from "libsql";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Read from source so seeded rows never drift from the server's cache version. */
function insightVersion(): number {
  const source = readFileSync(resolve(import.meta.dirname, "../../../packages/backend-core/lap-analysis/insights.ts"), "utf8");
  const match = /STATIC_LAP_ANALYSIS_VERSION = (\d+);/.exec(source);
  if (!match) throw new Error("STATIC_LAP_ANALYSIS_VERSION not found");
  return Number(match[1]);
}

interface SeedFinding {
  id: string;
  severity: "info" | "warning" | "critical";
  label: string;
  category: "driving" | "tires";
  detail: string;
  frameIndices: number[];
  timeLossS?: number;
}

export function finding(id: string, severity: SeedFinding["severity"] = "info", extra: Partial<SeedFinding> = {}): SeedFinding {
  return { id, severity, label: id, category: id.startsWith("tire-") ? "tires" : "driving", detail: "", frameIndices: [], ...extra };
}

export function trailBrake(trailZones: number, brakeZones: number): SeedFinding {
  return finding("driving-trail-brake", "info", { detail: `${trailZones}/${brakeZones} brake zones (${((trailZones / brakeZones) * 100).toFixed(0)}%)` });
}

interface SeedLap {
  lapTime?: number;
  isValid?: boolean;
  /** `null` leaves the lap unanalysed. Seeded laps have no telemetry, so backfill cannot analyse them. */
  findings?: SeedFinding[] | null;
}

interface SeedSession {
  daysAgo: number;
  type?: "practice" | "race";
  laps?: SeedLap[];
  /** Grid and finishing position, for racecraft. */
  result?: { grid: number; finish: number };
}

const isoDaysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

/**
 * Controlled Driver overview data in the current worker's seeded server database.
 * Always call `restore()` in `finally`: other specs share this database.
 */
export function openDriverOverviewSeed(gameId: string) {
  const database = new Database(resolve(runtime.seeded.dataDir, "app.db"));
  database.exec("PRAGMA busy_timeout=10000");
  const version = insightVersion();
  const run = (sql: string, ...args: (string | number | null)[]) => database.prepare(sql).run(...args);
  const all = <T>(sql: string, ...args: (string | number | null)[]) => database.prepare(sql).all(...args) as T[];
  const added: number[] = [];
  const undo: (() => void)[] = [];
  const lastRunId = all<{ id: number }>("SELECT COALESCE(MAX(id), 0) id FROM driver_profile_runs")[0]!.id;
  const hadProfile = all("SELECT 1 FROM driver_profiles WHERE game_id=?", gameId).length > 0;

  return {
    /** Hides the game's existing sessions, so only `addSession` data is visible. */
    isolate(): void {
      const hidden = all<{ id: number; ownership: string }>("SELECT id, ownership FROM sessions WHERE game_id=? AND ownership!='others'", gameId);
      for (const session of hidden) run("UPDATE sessions SET ownership='others' WHERE id=?", session.id);
      undo.push(() => {
        for (const session of hidden) run("UPDATE sessions SET ownership=? WHERE id=?", session.ownership, session.id);
      });
    },

    addSession({ daysAgo, type = "practice", laps = [], result }: SeedSession): number {
      const createdAt = isoDaysAgo(daysAgo);
      const sessionId = Number(run(
        "INSERT INTO sessions(game_id, car_id, track_id, session_type, ownership, created_at) VALUES (?, '1', '1', ?, 'mine', ?)",
        gameId, type, createdAt,
      ).lastInsertRowid);
      added.push(sessionId);
      const clockDomain = `e2e-clock-${sessionId}`;
      const selfStint = (startMs: number, endMs: number) => ({
        gameId, source: "e2e-native", sessionId: `e2e-session-${sessionId}`, clockDomain, startMs, endMs,
        evidenceValidUntilMs: endMs, attribution: "Self", bindingRevision: 1,
        actor: { gameId, source: "e2e-native", actorId: "e2e-self", bindingScope: "installation",
          sessionId: `e2e-session-${sessionId}`, clockDomain, observedAtMs: startMs },
      });
      run("UPDATE sessions SET driver_attribution='Self', driver_attribution_stints=? WHERE id=?",
        JSON.stringify([selfStint(0, (laps.length + 1) * 100_000)]), sessionId);
      laps.forEach((lap, index) => {
        const startMs = (index + 1) * 100_000;
        const endMs = startMs + 100_000;
        const lapId = Number(run(
          "INSERT INTO laps(session_id, lap_number, lap_time, is_valid, created_at, driver_attribution, driver_attribution_stints, source_clock_domain, source_lap_start_ms, source_lap_end_ms) VALUES (?, ?, ?, ?, ?, 'Self', ?, ?, ?, ?)",
          sessionId, index + 1, lap.lapTime ?? 90, lap.isValid === false ? 0 : 1, createdAt,
          JSON.stringify([selfStint(startMs, endMs)]), clockDomain, startMs, endMs,
        ).lastInsertRowid);
        if (lap.findings === null) return;
        run(
          "INSERT INTO lap_metrics(lap_id, algo_version, insight_version, insights, unavailable_detectors, segment_stats) VALUES (?, 1, ?, ?, '[]', '[]')",
          lapId, version, JSON.stringify(lap.findings ?? []),
        );
      });
      if (result) {
        run("INSERT INTO session_results(session_id, session_type, finishing_position, qualifying_position) VALUES (?, ?, ?, ?)",
          sessionId, type, result.finish, result.grid);
      }
      return sessionId;
    },

    /**
     * Moves the game's real recorded laps to `daysAgo` and makes their cached
     * findings missing or stale, so the analyse action has real work. Returns the lap count.
     */
    makeRecordedLapsUnanalysed(daysAgo = 1): number {
      const laps = all<{ id: number; created_at: string }>(
        "SELECT l.id, l.created_at FROM laps l JOIN sessions s ON s.id=l.session_id WHERE s.game_id=? AND s.ownership!='others'",
        gameId,
      );
      const createdAt = isoDaysAgo(daysAgo);
      laps.forEach((lap, index) => {
        run("UPDATE laps SET created_at=? WHERE id=?", createdAt, lap.id);
        if (index % 2) run("UPDATE lap_metrics SET insight_version=0 WHERE lap_id=?", lap.id);
        else run("DELETE FROM lap_metrics WHERE lap_id=?", lap.id);
      });
      undo.push(() => {
        for (const lap of laps) run("UPDATE laps SET created_at=? WHERE id=?", lap.created_at, lap.id);
      });
      return laps.length;
    },

    /**
     * Inserts a succeeded AI run. A `plan` without `advice` is an old-format run;
     * advice citing an id absent from the overview is stale advice.
     */
    addStoredRun(plan: { headline: string; summary: string; advice?: { faultId: string; action: string }[] }): number {
      return Number(run(
        "INSERT INTO driver_profile_runs(scope_key, game_id, pool_key, status, plan, model, completed_at) VALUES (?, ?, 'e2e-stored', 'succeeded', ?, 'stub', datetime('now'))",
        JSON.stringify([gameId, null, null]), gameId, JSON.stringify(plan),
      ).lastInsertRowid);
    },

    /** Also removes every AI run created for this game since the seed was opened. */
    restore(): void {
      try {
        run("DELETE FROM driver_profile_runs WHERE game_id=? AND id>?", gameId, lastRunId);
        if (!hadProfile) run("DELETE FROM driver_profiles WHERE game_id=?", gameId);
        for (const sessionId of added.splice(0)) {
          run("DELETE FROM lap_metrics WHERE lap_id IN (SELECT id FROM laps WHERE session_id=?)", sessionId);
          run("DELETE FROM session_results WHERE session_id=?", sessionId);
          run("DELETE FROM laps WHERE session_id=?", sessionId);
          run("DELETE FROM sessions WHERE id=?", sessionId);
        }
        for (const revert of undo.splice(0).reverse()) revert();
      } finally {
        database.close();
      }
    },
  };
}
