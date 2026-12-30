import type { Client, Transaction } from "@libsql/client/sqlite3";
import { pendingMigrations } from "./migration-plan";

type MigrationIdentity = { version: number; name: string };

interface MigrationRelocation {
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

const raceroomSummaryRebuildRelocation = {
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

export const experimentOutingsRelocation = {
  name: "experiment outings",
  oldVersions: [105],
  version: 109,
  requiredColumns: [
    { table: "laps", column: "experiment_outing" },
    { table: "experiment_runs", column: "outing" },
  ],
} as const;

export const raceroomMigrationRelocations = [
  raceroomTimingProvenanceRelocation,
  raceroomSummaryRebuildRelocation,
] as const;

type MigrationMove = { sourceVersion: number; version: number; name: string; relocation: MigrationRelocation };

async function findMove(tx: Transaction, migration: MigrationRelocation): Promise<MigrationMove | null> {
  const matching = await tx.execute({
    sql: `SELECT version FROM schema_migrations
      WHERE version IN (${migration.oldVersions.join(",")}) AND name = ? ORDER BY version`,
    args: [migration.name],
  });
  if (matching.rows.length > 1) throw new Error(`Ambiguous migration history for "${migration.name}"`);
  const row = matching.rows[0];
  if (!row) return null;
  return { sourceVersion: Number(row.version), version: migration.version, name: migration.name, relocation: migration };
}

/** Unknown history and version collisions must leave every source entry untouched. */
async function assertProjectedHistory(tx: Transaction, moves: readonly MigrationMove[], knownMigrations: readonly MigrationIdentity[]): Promise<void> {
  const history = await tx.execute("SELECT version, name FROM schema_migrations ORDER BY version");
  const projected = history.rows.map((row) => {
    const version = Number(row.version);
    const name = String(row.name);
    const move = moves.find((item) => item.sourceVersion === version && item.name === name);
    return { version: move?.version ?? version, name };
  });
  pendingMigrations(knownMigrations, projected);
  const versions = new Set<number>();
  for (const { version } of projected) {
    if (versions.has(version)) throw new Error(`Ambiguous migration history: multiple entries resolve to v${version}`);
    versions.add(version);
  }
}

async function assertMoveEvidence(tx: Transaction, { name, sourceVersion, relocation }: MigrationMove): Promise<void> {
  for (const required of relocation.requiredColumns ?? []) {
    const columns = await tx.execute(`PRAGMA table_info(${required.table})`);
    if (!columns.rows.some((row) => row.name === required.column)) {
      throw new Error(`Cannot reconcile "${name}" from v${sourceVersion}: expected ${required.table}.${required.column} to exist`);
    }
  }
  if (relocation.requiredEvidence !== "race-room-summary-state") return;
  const missing = await tx.execute(`SELECT s.id FROM sessions s
    WHERE s.game_id = 'raceroom' AND s.ownership = 'mine' AND s.raw_file IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM dashboard_summary_state st WHERE st.session_id = s.id)
    LIMIT 1`);
  if (missing.rows.length) {
    throw new Error(`Cannot reconcile "${name}" from v${sourceVersion}: RaceRoom summary state is missing for session ${String(missing.rows[0]!.id)}`);
  }
}

/** Relocate only an exact known migration identity, retaining its applied_at value. */
export async function reconcileMigrationHistory(
  client: Client,
  relocations: readonly MigrationRelocation[],
  knownMigrations: readonly MigrationIdentity[],
): Promise<void> {
  if (relocations.length === 0) return;
  const tx = await client.transaction("write");
  try {
    const moves: MigrationMove[] = [];
    for (const relocation of relocations) {
      const move = await findMove(tx, relocation);
      if (move) moves.push(move);
    }
    await assertProjectedHistory(tx, moves, knownMigrations);
    for (const move of moves) await assertMoveEvidence(tx, move);

    // Delete all source versions before inserting targets. This handles the
    // historical v106 -> 107 and v105 -> 106 chain atomically without a
    // transient primary-key collision; rollback restores every original row.
    const relocated: Array<[version: number, name: string, appliedAt: string]> = [];
    for (const move of moves) {
      const deleted = await tx.execute({
        sql: "DELETE FROM schema_migrations WHERE version = ? AND name = ? RETURNING applied_at",
        args: [move.sourceVersion, move.name],
      });
      relocated.push([move.version, move.name, String(deleted.rows[0]!.applied_at)]);
    }
    for (const args of relocated) {
      await tx.execute({ sql: "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)", args });
    }
    await tx.commit();
  } catch (error) {
    await tx.rollback();
    throw error;
  }
}
