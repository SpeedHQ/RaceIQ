import { createClient as createSqliteClient, type Client } from "@libsql/client/sqlite3";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import * as schema from "./schema";
import { migrations } from "./migrations";
import { pendingMigrations } from "./migration-plan";
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { isMainThread } from "node:worker_threads";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import { assertDashboardDatabasePresent } from "@raceiq/runtime-config/dashboard-access-state";
import { createDatabaseWorkerClient, installDatabaseWriteAuthority, withDatabaseWrite } from "./write-coordination";

// Always resolve the data dir, even when the DB itself lives in memory: the
// call doubles as the safety net that throws if a test run somehow reaches
// here with DATA_DIR unset (see packages/runtime-config/data-dir.ts), and sibling state such as
// settings.json still lives on disk.
const DB_DIR = resolveDataDir();

/**
 * Opt-in only: set DB_IN_MEMORY=1. Tests deliberately do NOT default to this.
 *
 * `:memory:` in libsql is per-connection, not per-process. Migrations run on
 * the connection this module opens; any second connection the client opens is
 * a brand-new empty database, so queries there fail with "no such table: X"
 * for whichever table they touch. A file: DB is shared across connections and
 * does not have this failure mode.
 *
 * Measured on an 11-file subset: DB_IN_MEMORY=1 gave 59 pass / 18 fail (all
 * "no such table"), the same files on the file DB gave 77 pass / 0 fail.
 * Don't flip this default without re-running that comparison.
 */
const IN_MEMORY = process.env.DB_IN_MEMORY === "1";
const disabled = process.env.RACEIQ_DISABLE_DATABASE === "1";

// Ensure data directory exists
if (!existsSync(DB_DIR)) {
  mkdirSync(DB_DIR, { recursive: true });
}

export const DB_PATH = join(
  DB_DIR,
  process.env.RACEIQ_TEST_MODE === "1" ? "test.db" : "app.db",
);

// Check before libSQL can create a replacement or migrate an older database.
if (!disabled) assertDashboardDatabasePresent(DB_PATH);

function migrateLegacyDatabase(): void {
  const legacyPath = join(DB_DIR, "forza-telemetry.db");
  const currentPath = DB_PATH;
  if (!existsSync(legacyPath) || existsSync(currentPath)) return;
  renameSync(legacyPath, currentPath);
  console.log(`[DB] Migrated legacy database from "${legacyPath}" to "${currentPath}".`);
}

if (!disabled && !IN_MEMORY && process.env.RACEIQ_TEST_MODE !== "1") {
  migrateLegacyDatabase();
}

// Worker contexts must receive the backend authority through the lease bridge.
// Only the backend/main entry point can install the local permit owner.
if (!disabled && isMainThread) installDatabaseWriteAuthority();

function unavailable<T extends object>(): T {
  return new Proxy({} as T, { get() { throw new Error("Database access during recording conversion"); } });
}

const client: Client = disabled ? unavailable<Client>() : isMainThread
  ? createSqliteClient({ url: IN_MEMORY ? ":memory:" : `file:${DB_PATH}` })
  : createDatabaseWorkerClient();

// Bindings are created synchronously so importing this module can never block
// and `db` can never be observed in its temporal dead zone. All async setup
// (PRAGMAs, migrations, backfills) moved into initDb() below.
const connect = (connection: Client) => drizzle(connection, { schema });
type AppDatabase = LibSQLDatabase<typeof schema> & { $client: Client };
export const db = disabled ? unavailable<AppDatabase>() : connect(client);
export { client };

// Application reads use a separate connection so they never enter another
// operation's write transaction or wait for the application write permit.
export const readClient: Client = disabled || IN_MEMORY ? client : createSqliteClient({ url: `file:${DB_PATH}` });
export const readDb = disabled ? db : connect(readClient);

export function closeDb(): void {
  if (readClient !== client) readClient.close();
  client.close();
}

let initPromise: Promise<void> | null = null;

/**
 * Idempotent async DB setup. Must be awaited once by every entry point before
 * queries run: the server (server/index.ts), the test preload
 * (test/support/setup-data-dir.ts), and standalone scripts.
 *
 * Previously this ran as top-level await in module scope. That made every
 * importer of `db` wait on the module graph, so a SQLite/WAL lock here wedged
 * the whole process before any test started — the per-test timeout could never
 * fire — and any access to `db` while this was suspended threw
 * "Cannot access 'db' before initialization".
 */
export function initDb(): Promise<void> {
  if (!initPromise) initPromise = withDatabaseWrite(async () => {

// Wait up to 5s when another connection holds the lock. Set this first: switching
// to WAL needs a lock too, and fails immediately without a busy timeout.
await client.execute("PRAGMA busy_timeout = 5000");
// Enable WAL mode for better concurrent read/write performance
await client.execute("PRAGMA journal_mode = WAL");
// SQLite runs on the main thread; FULL flushes the WAL to disk on every commit, which
// stalls telemetry ingest on Windows. WAL + NORMAL stays corruption-safe and only syncs at checkpoints.
await client.execute("PRAGMA synchronous = NORMAL");
await client.execute("PRAGMA foreign_keys = ON");
if (readClient !== client) {
  await readClient.execute("PRAGMA busy_timeout = 5000");
  await readClient.execute("PRAGMA foreign_keys = ON");
  await readClient.execute("PRAGMA query_only = ON");
}

// ── Migration system ────────────────────────────────────────────────
await client.execute(`
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version    INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

async function runMigrations() {
  // Earlier feature builds used IDs now owned by main. Relocate only known
  // named entries, preserving timestamps and the schema changes already applied.
  const recordingHistory = [
    { name: "persist archival recording frequency caps", oldVersions: [76, 77], version: 81 },
    { name: "mark failed strategy backfill attempts", oldVersions: [91], version: 95 },
    { name: "pin race plans by combo", oldVersions: [85, 87, 89, 90], version: 94 },
    { name: "persist durable stint strategy evidence and ordering", oldVersions: [82, 84, 86, 88, 89], version: 93 },
    { name: "persist saved race plans", oldVersions: [83, 85, 87, 88], version: 92 },
    { name: "reconcile all AC Evo recordings to discover Tourist layouts", oldVersions: [76], version: 78 },
  ];
  const tx = await client.transaction("write");
  try {
    for (const migration of recordingHistory) {
      const oldVersions = migration.oldVersions.join(",");
      const previous = await tx.execute({
        sql: `SELECT version FROM schema_migrations WHERE version IN (${oldVersions}) AND name = ?`,
        args: [migration.name],
      });
      if (!previous.rows.length) continue;
      const existing = await tx.execute({ sql: "SELECT name FROM schema_migrations WHERE version = ?", args: [migration.version] });
      if (existing.rows.length && existing.rows[0]!.name !== migration.name) {
        throw new Error("Recording frequency migration conflicts with the recorded database history");
      }
      await tx.execute({
        sql: `INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
          SELECT ?, name, applied_at FROM schema_migrations
          WHERE version IN (${oldVersions}) AND name = ? ORDER BY version DESC LIMIT 1`,
        args: [migration.version, migration.name],
      });
      await tx.execute({
        sql: `DELETE FROM schema_migrations WHERE version IN (${oldVersions}) AND name = ?`,
        args: [migration.name],
      });
    }
    await tx.commit();
  } catch (error) {
    await tx.rollback();
    throw error;
  }
  // Unreleased feature builds used IDs now owned by main. Move only their
  // named ledger entries; preserve their tables, credentials, and sessions.
  const legacy = await client.execute(`SELECT version, name FROM schema_migrations
    WHERE version IN (63, 64, 68) AND name = 'persist dashboard access and login sessions'
       OR version = 63 AND name = 'persist live session bookmarks'`);
  if (legacy.rows.length) {
    const tx = await client.transaction("write");
    try {
      const authRows = legacy.rows.filter((row) => row.name === "persist dashboard access and login sessions");
      if (authRows.length) {
        const existing = await tx.execute("SELECT name FROM schema_migrations WHERE version = 75");
        if (existing.rows.length && existing.rows[0]!.name !== "persist dashboard access and login sessions") {
          throw new Error("Dashboard access migration conflicts with the recorded database history");
        }
        await tx.execute(`INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
          SELECT 75, name, applied_at FROM schema_migrations
          WHERE version IN (63, 64, 68) AND name = 'persist dashboard access and login sessions'
          ORDER BY version DESC LIMIT 1`);
        await tx.execute("DELETE FROM schema_migrations WHERE version IN (63, 64, 68) AND name = 'persist dashboard access and login sessions'");
      }
      await tx.execute("DELETE FROM schema_migrations WHERE version = 63 AND name = 'persist live session bookmarks'");
      await tx.commit();
    } catch (error) {
      await tx.rollback();
      throw error;
    }
  }
  const appliedRows = await client.execute("SELECT version, name FROM schema_migrations");
  const pending = pendingMigrations(migrations, appliedRows.rows.map((row) => ({
    version: Number(row.version), name: String(row.name),
  })));

  if (pending.length === 0) return;

  console.log(`[DB] Running ${pending.length} migration(s)...`);

  // Disable FK enforcement during migrations so schema rebuilds (e.g. dropping
  // and recreating a table to remove a column default) can proceed even when
  // other tables reference the dropped one. SQLite requires this pragma to be
  // set outside any transaction, which is why it lives at the runner level.
  await client.execute("PRAGMA foreign_keys = OFF");

  try {
    for (const migration of pending) {
      console.log(`[DB]   v${migration.version}: ${migration.name}`);
      const tx = await client.transaction("write");
      try {
        for (const sql of migration.sql) {
          try {
            await tx.execute(sql);
          } catch (stmtErr: unknown) {
            // ALTER TABLE ADD COLUMN is idempotent — ignore "duplicate column name" errors
            const msg = stmtErr instanceof Error ? stmtErr.message : String(stmtErr);
            if (!msg.includes("duplicate column name")) throw stmtErr;
          }
        }
        await tx.execute({
          sql: "INSERT INTO schema_migrations (version, name) VALUES (?, ?)",
          args: [migration.version, migration.name],
        });
        await tx.commit();
      } catch (err) {
        await tx.rollback();
        throw err;
      }
    }
  } finally {
    await client.execute("PRAGMA foreign_keys = ON");
  }

  console.log(`[DB] Migrations complete.`);
}

await runMigrations();

// Seed default profile if none exist
const profileCount = await client.execute("SELECT COUNT(*) as c FROM profiles");
if (Number(profileCount.rows[0].c) === 0) {
  await client.execute("INSERT INTO profiles (name) VALUES ('Driver 1')");
}
// Backfill any laps that have no profile assigned
await client.execute("UPDATE laps SET profile_id = (SELECT id FROM profiles ORDER BY id LIMIT 1) WHERE profile_id IS NULL");

// ── Orphaned tuning-stamp sweep ─────────────────────────────────────
// Laps carry experiment_id / experiment_version_id foreign keys, but there is
// no cascade: if a experiments / experiment_versions row disappears (a DB reset
// or swap that drops those tables while laps persist), the laps are left
// pointing at ids that no longer resolve. Those dangling ids make the review
// page (and any tuning dashboard) request a session that 404s. Null them out
// on every boot — idempotent, cheap, and catches orphans from any cause.
const orphanSession = await client.execute(
  "UPDATE laps SET experiment_id = NULL WHERE experiment_id IS NOT NULL AND experiment_id NOT IN (SELECT id FROM experiments)",
);
const orphanTest = await client.execute(
  "UPDATE laps SET experiment_version_id = NULL WHERE experiment_version_id IS NOT NULL AND experiment_version_id NOT IN (SELECT id FROM experiment_versions)",
);
const orphanCleared = Number(orphanSession.rowsAffected ?? 0) + Number(orphanTest.rowsAffected ?? 0);
if (orphanCleared > 0) {
  console.log(`[DB] Cleared ${orphanCleared} orphaned tuning stamp(s) on laps (parent session/test gone)`);
}
  });
  return initPromise;
}
