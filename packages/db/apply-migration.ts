import type { Client } from "@libsql/client/sqlite3";
import type { migrations } from "./migrations";

export async function applyMigration(client: Client, migration: (typeof migrations)[number]): Promise<void> {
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
