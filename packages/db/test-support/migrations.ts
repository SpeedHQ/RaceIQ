import { createClient, type Client } from "@libsql/client/sqlite3";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrations } from "../migrations";
import { pendingMigrations } from "../migration-plan";

/** On Linux `copyFile` can wait for the source to reach the disk, which took over 20 seconds on a busy CI runner. */
async function copyDatabase(source: string, target: string): Promise<void> {
  await writeFile(target, await readFile(source));
}

/** These databases are deleted after the test, so waiting for the disk or keeping a journal file adds only time. Each new connection needs this again. */
async function skipDurability(client: Client): Promise<void> {
  await client.execute("PRAGMA synchronous = OFF");
  // A database in WAL mode may be open elsewhere, and leaving WAL needs an exclusive lock.
  const { rows } = await client.execute("PRAGMA journal_mode");
  if (rows[0]?.journal_mode === "delete") await client.execute("PRAGMA journal_mode = MEMORY");
}

export async function bootstrap(client: Client): Promise<void> {
  await skipDurability(client);
  await client.execute("PRAGMA foreign_keys = ON");
  await client.execute(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);
}

export async function runMigrations(
  client: Client,
  throughVersion = Number.POSITIVE_INFINITY,
  migrationSet = migrations,
): Promise<number> {
  const appliedRows = await client.execute("SELECT version, name FROM schema_migrations");
  const pending = pendingMigrations(migrationSet, appliedRows.rows.map((row) => ({
    version: Number(row.version), name: String(row.name),
  }))).filter((migration) => migration.version <= throughVersion);

  if (pending.length === 0) return 0;

  await client.execute("PRAGMA foreign_keys = OFF");
  try {
    for (const migration of pending) {
      // Each write transaction opens a new connection.
      await skipDurability(client);
      const tx = await client.transaction("write");
      try {
        for (const sql of migration.sql) {
          try {
            await tx.execute(sql);
          } catch (stmtErr: unknown) {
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
  return pending.length;
}

export async function getAppliedVersions(client: Client): Promise<number[]> {
  const rows = await client.execute("SELECT version FROM schema_migrations ORDER BY version");
  return rows.rows.map((r) => Number(r.version));
}

function nextDbPath(label: string): string {
  return join(tmpdir(), `raceiq-migrations-${label}${randomUUID()}.db`);
}

export function newClient(): Client {
  return createClient({ url: `file:${nextDbPath("")}` });
}

type MigrationList = typeof migrations;
const templates = new Map<string, Map<number, Promise<string>>>();

/**
 * Bootstrapped DB migrated through `throughVersion`, copied from a per-process template so
 * each caller skips replaying history. A new template starts from the nearest lower one.
 * A non-default migration list needs its own `key`.
 * Equivalent to `newClient()` + `bootstrap()` + `runMigrations(client, throughVersion[, set])`.
 */
export async function newMigratedClient(
  throughVersion: number,
  custom?: { key: string; migrationSet: MigrationList },
): Promise<Client> {
  const setKey = custom?.key ?? "default";
  let byVersion = templates.get(setKey);
  if (!byVersion) {
    byVersion = new Map();
    templates.set(setKey, byVersion);
  }
  let template = byVersion.get(throughVersion);
  if (!template) {
    let baseVersion = -1;
    for (const version of byVersion.keys()) {
      if (version < throughVersion && version > baseVersion) baseVersion = version;
    }
    const base = byVersion.get(baseVersion);
    template = (async () => {
      const path = nextDbPath("template-");
      if (base) await copyDatabase(await base, path);
      const source = createClient({ url: `file:${path}` });
      try {
        await bootstrap(source);
        await runMigrations(source, throughVersion, custom?.migrationSet ?? migrations);
      } finally {
        source.close();
      }
      return path;
    })();
    byVersion.set(throughVersion, template);
  }
  const target = nextDbPath("");
  await copyDatabase(await template, target);
  const client = createClient({ url: `file:${target}` });
  await bootstrap(client);
  return client;
}
