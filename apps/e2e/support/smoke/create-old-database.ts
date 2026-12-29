import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createClient } from "@libsql/client";
import { migrations } from "@raceiq/db/migrations";

/** The release schema before dashboard access and the dashboard read model existed. */
const OLD_VERSION = 66;

// An existing installation: one Forza session with two laps, stored by the old schema.
const dataDir = process.env.DATA_DIR;
if (!dataDir?.split(/[\\/]+/).some((part) => part.includes("test-data"))) throw new Error("Old database fixture requires an isolated test-data directory");
mkdirSync(dataDir, { recursive: true });
const client = createClient({ url: `file:${resolve(dataDir, "app.db")}` });
try {
  await client.execute("PRAGMA foreign_keys = OFF");
  await client.execute("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
  for (const migration of migrations.filter(({ version }) => version <= OLD_VERSION)) {
    for (const sql of migration.sql) {
      await client.execute(sql).catch((error: unknown) => {
        if (!String(error).includes("duplicate column name")) throw error;
      });
    }
    await client.execute({ sql: "INSERT INTO schema_migrations (version, name) VALUES (?, ?)", args: [migration.version, migration.name] });
  }
  await client.execute("INSERT INTO profiles (name) VALUES ('Existing driver')");
  const session = await client.execute("INSERT INTO sessions (game_id, car_id, track_id, session_type) VALUES ('fm-2023', '641', '5', 'practice')");
  for (const [lapNumber, lapTime] of [[1, 131.25], [2, 129.5]] as const) {
    await client.execute({
      sql: "INSERT INTO laps (session_id, lap_number, lap_time, is_valid, profile_id) VALUES (?, ?, ?, 1, 1)",
      args: [session.lastInsertRowid!, lapNumber, lapTime],
    });
  }
} finally {
  client.close();
}
