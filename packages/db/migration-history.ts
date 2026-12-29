import type { Client } from "@libsql/client/sqlite3";
import { pendingMigrations } from "./migration-plan";

type MigrationIdentity = { version: number; name: string };

export interface MigrationRelocation {
  name: string;
  oldVersions: readonly number[];
  version: number;
  requiredColumns?: readonly { table: string; column: string }[];
  requiredEvidence?: "race-room-summary-state";
}

export const raceroomTimingProvenanceRelocation = {
  name: "lap timing provenance",
  oldVersions: [92, 104, 105],
  version: 106,
  requiredColumns: [{ table: "laps", column: "timing_source" }],
} as const;

export const raceroomSummaryRebuildRelocation = {
  name: "requeue RaceRoom summaries for native track metadata",
  oldVersions: [105, 106],
  version: 107,
  requiredColumns: [
    { table: "sessions", column: "id" },
    { table: "sessions", column: "game_id" },
    { table: "sessions", column: "ownership" },
    { table: "sessions", column: "raw_file" },
    { table: "dashboard_summary_state", column: "session_id" },
    { table: "dashboard_summary_state", column: "source_revision" },
    { table: "dashboard_summary_state", column: "published_revision" },
    { table: "dashboard_summary_state", column: "processor_version" },
    { table: "dashboard_summary_state", column: "metadata_dirty" },
    { table: "dashboard_summary_state", column: "capture_dirty" },
    { table: "dashboard_summary_state", column: "capture_ready" },
    { table: "dashboard_summary_state", column: "deleted" },
    { table: "dashboard_summary_state", column: "updated_at" },
  ],
  requiredEvidence: "race-room-summary-state",
} as const;

export const raceroomMigrationRelocations = [
  raceroomTimingProvenanceRelocation,
  raceroomSummaryRebuildRelocation,
] as const;

/** Relocate only an exact known migration identity, retaining its applied_at value. */
export async function reconcileMigrationHistory(
  client: Client,
  relocations: readonly MigrationRelocation[],
  knownMigrations: readonly MigrationIdentity[],
): Promise<void> {
  if (relocations.length === 0) return;
  const tx = await client.transaction("write");
  try {
    const history = await tx.execute("SELECT version, name, applied_at FROM schema_migrations ORDER BY version");
    const moves: Array<{ sourceVersion: number; version: number; name: string; appliedAt: string; relocation: MigrationRelocation }> = [];
    const sourceVersions = new Set<number>();
    for (const migration of relocations) {
      const oldVersions = migration.oldVersions.join(",");
      const matching = await tx.execute({
        sql: `SELECT version, name, applied_at FROM schema_migrations
          WHERE version IN (${oldVersions}) AND name = ? ORDER BY version`,
        args: [migration.name],
      });
      if (matching.rows.length > 1) {
        throw new Error(`Ambiguous migration history for "${migration.name}"`);
      }
      const row = matching.rows[0];
      if (!row) continue;
      const sourceVersion = Number(row.version);
      if (sourceVersion === migration.version) {
        throw new Error(`Ambiguous migration history: "${migration.name}" is listed as both historical and current`);
      }
      if (sourceVersions.has(sourceVersion)) {
        throw new Error(`Ambiguous migration history at v${sourceVersion}`);
      }
      sourceVersions.add(sourceVersion);
      moves.push({ sourceVersion, version: migration.version, name: migration.name, appliedAt: String(row.applied_at), relocation: migration });
    }

    const projected = history.rows.map((row) => {
      const version = Number(row.version);
      const name = String(row.name);
      const move = moves.find((item) => item.sourceVersion === version && item.name === name);
      return { version: move?.version ?? version, name };
    });
    // Validate complete ledger before mutation. Unknown history and version
    // collisions must leave every source entry untouched.
    pendingMigrations(knownMigrations, projected);
    const projectedVersions = new Set<number>();
    for (const entry of projected) {
      if (projectedVersions.has(entry.version)) {
        throw new Error(`Ambiguous migration history: multiple entries resolve to v${entry.version}`);
      }
      projectedVersions.add(entry.version);
    }

    const movingSourceVersions = new Set(moves.map((move) => move.sourceVersion));
    for (const move of moves) {
      const target = history.rows.find((row) => Number(row.version) === move.version);
      if (target && !movingSourceVersions.has(Number(target.version))) {
        throw new Error(`Migration history conflict at v${move.version}: cannot relocate "${move.name}"`);
      }
      for (const required of move.relocation.requiredColumns ?? []) {
        const columns = await tx.execute(`PRAGMA table_info(${required.table})`);
        if (!columns.rows.some((row) => row.name === required.column)) {
          throw new Error(
            `Cannot reconcile "${move.name}" from v${move.sourceVersion}: ` +
            `expected ${required.table}.${required.column} to exist`,
          );
        }
      }
      if (move.relocation.requiredEvidence === "race-room-summary-state") {
        const missing = await tx.execute(`SELECT s.id FROM sessions s
          WHERE s.game_id = 'raceroom' AND s.ownership = 'mine' AND s.raw_file IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM dashboard_summary_state st WHERE st.session_id = s.id)
          LIMIT 1`);
        if (missing.rows.length) {
          throw new Error(
            `Cannot reconcile "${move.name}" from v${move.sourceVersion}: ` +
            `RaceRoom summary state is missing for session ${String(missing.rows[0]!.id)}`,
          );
        }
      }
    }

    // Delete all source versions before inserting targets. This handles the
    // historical v106 -> 107 and v105 -> 106 chain atomically without a
    // transient primary-key collision; rollback restores every original row.
    for (const move of moves) {
      await tx.execute({
        sql: "DELETE FROM schema_migrations WHERE version = ? AND name = ?",
        args: [move.sourceVersion, move.name],
      });
    }
    for (const move of moves) {
      await tx.execute({
        sql: "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
        args: [move.version, move.name, move.appliedAt],
      });
    }
    await tx.commit();
  } catch (error) {
    await tx.rollback();
    throw error;
  }
}
