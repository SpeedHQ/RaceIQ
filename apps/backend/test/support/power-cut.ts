import { copyFile } from "node:fs/promises";
import { createClient } from "@libsql/client/sqlite3";
import { DB_PATH } from "@raceiq/db";

/** The recording of a session as a computer would find it after a power cut: only synced database pages survive. */
export async function recordingAfterPowerCut(id: number): Promise<string> {
  // Next to the test database, whose folder is removed when the process ends and Windows has let go of it.
  const path = `${DB_PATH}.power-cut-${id}`;
  await copyFile(DB_PATH, path);
  const survived = createClient({ url: `file:${path}` });
  const { rows } = await survived.execute({ sql: "SELECT raw_file FROM sessions WHERE id=?", args: [id] });
  survived.close();
  return String(rows[0]?.raw_file);
}
