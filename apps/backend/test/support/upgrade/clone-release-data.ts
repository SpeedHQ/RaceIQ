import { cp } from "node:fs/promises";
import { join, sep } from "node:path";
import Database from "libsql";

/** Copy historical data without allowing maintenance in one test to mutate another fixture. */
export async function cloneReleaseData(source: string, destination: string) {
  const databasePath = join(source, "app.db");
  // An earlier connection keeps its -wal and -shm files until garbage collection, so they can disappear during a file copy.
  const databaseFiles = new Set([databasePath, `${databasePath}-wal`, `${databasePath}-shm`]);
  await cp(source, destination, { recursive: true, filter: (path) => !databaseFiles.has(path) });
  // The first process to open a database left by a killed server recovers it, and locks out the others meanwhile.
  const original = new Database(databasePath, { timeout: 30_000 });
  try {
    original.prepare("VACUUM INTO ?").run(join(destination, "app.db"));
  } finally {
    original.close();
  }
  const database = new Database(join(destination, "app.db"));
  try {
    // VACUUM INTO does not keep the write-ahead log that every release uses.
    database.exec("PRAGMA journal_mode=WAL");
    database.prepare(`UPDATE sessions SET raw_file=? || substr(raw_file,?)
      WHERE substr(raw_file,1,?)=?`).run(destination, source.length + 1, source.length + 1, `${source}${sep}`);
  } finally {
    database.close();
  }
  const settingsPath = join(destination, "settings.json");
  if (await Bun.file(settingsPath).exists()) {
    const settings = await Bun.file(settingsPath).json();
    if (typeof settings.recordingDirectory === "string" && settings.recordingDirectory.startsWith(`${source}${sep}`)) {
      settings.recordingDirectory = destination + settings.recordingDirectory.slice(source.length);
      await Bun.write(settingsPath, JSON.stringify(settings));
    }
  }
}
