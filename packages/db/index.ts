import { createClient as createSqliteClient, type Client } from "@libsql/client/sqlite3";
import { channel } from "node:diagnostics_channel";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import * as schema from "./schema";
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { isMainThread } from "node:worker_threads";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import { assertDashboardDatabasePresent } from "@raceiq/runtime-config/dashboard-access-state";
import { openCheckpointClient, openReadClient, openWriteClient } from "./sqlite-connections";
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

const turnedOff = channel("raceiq:database-turned-off");

function unavailable<T extends object>(): T {
  return new Proxy({} as T, {
    get() {
      turnedOff.publish(undefined);
      throw new Error("The database is turned off in this process");
    },
  });
}

// Application reads use a separate connection so they never enter another
// operation's write transaction or wait for the application write permit.
const separateReadClient = disabled || IN_MEMORY ? null : openReadClient(DB_PATH);

const client: Client = disabled ? unavailable<Client>() : isMainThread
  ? IN_MEMORY ? createSqliteClient({ url: ":memory:" }) : openWriteClient(DB_PATH)
  : createDatabaseWorkerClient(separateReadClient);

// Bindings are created synchronously so importing this module can never block
// and `db` can never be observed in its temporal dead zone. All async setup
// (PRAGMAs, migrations, backfills) moved into initDb() below.
const connect = (connection: Client) => drizzle(connection, { schema });
type AppDatabase = LibSQLDatabase<typeof schema> & { $client: Client };
export const db = disabled ? unavailable<AppDatabase>() : connect(client);
export { client };

export const readClient: Client = separateReadClient ?? client;
export const readDb = disabled ? db : connect(readClient);

let checkpointClient: Client | null = null;

/**
 * Makes every change committed so far survive a power cut. Normal commits can still be lost then, so call this
 * before deleting a file that an earlier version of the database uses. Returns false when a reader is in the way.
 */
export function flushDatabaseToDisk(): Promise<boolean> {
  if (disabled || IN_MEMORY) return Promise.resolve(true);
  return withDatabaseWrite(async () => {
    checkpointClient ??= openCheckpointClient(DB_PATH);
    const [result] = (await checkpointClient.execute("PRAGMA wal_checkpoint(FULL)")).rows;
    return result !== undefined && Number(result.busy) === 0 && Number(result.log) === Number(result.checkpointed);
  }, undefined, "database flush");
}

export function closeDb(): void {
  checkpointClient?.close();
  checkpointClient = null;
  if (readClient !== client) readClient.close();
  client.close();
}

