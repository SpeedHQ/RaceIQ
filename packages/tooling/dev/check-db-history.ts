import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { pendingMigrations } from "../../db/migration-plan";
import { migrations } from "../../db/migrations";

export function checkDbHistory(path: string): number {
  if (!isAbsolute(path) || !existsSync(path) || existsSync(`${path}-wal`) || existsSync(`${path}-shm`)) {
    throw new Error("Provide an absolute path to a database snapshot without WAL/SHM sidecars");
  }
  const db = new Database(path, { readonly: true });
  try {
    const history = db.query<{ version: number; name: string }, []>(
      "SELECT version, name FROM schema_migrations",
    ).all();
    return pendingMigrations(migrations, history).length;
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error("Usage: bun packages/tooling/dev/check-db-history.ts /absolute/snapshot.db");
  console.log(`Migration identities match; ${checkDbHistory(process.argv[2]!)} pending. No migrations were run.`);
}
