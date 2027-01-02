#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createClient } from "@libsql/client";

// The replay records laps and questions, so it must never write to the driver's own database.
const source = resolve(process.env.DATA_DIR || "data");
const [wanted, ...rest] = process.argv.slice(2);
if (!existsSync(resolve(source, "app.db"))) throw Error(`No RaceIQ database in ${source}`);
const database = createClient({ url: `file:${resolve(source, "app.db")}` });
const { rows: [session] } = await database.execute({
  sql: "SELECT id, raw_file FROM sessions s WHERE game_id='ac-evo' AND raw_file LIKE '%capture-manifest.json' AND coalesce(id=?, (SELECT count(*) FROM laps WHERE session_id=s.id) >= 3) ORDER BY id DESC LIMIT 1",
  args: [wanted && wanted !== "last" ? Number(wanted) : null],
});
if (!session) throw Error("No recorded AC Evo session with at least three laps was found");
const { rows: drivers } = await database.execute({ sql: "SELECT payload FROM events WHERE session_id=? AND source='standings' ORDER BY id", args: [session.id!] });
const names = drivers.map(({ payload }) => { const { carId, name } = JSON.parse(String(payload)); return [carId, name]; });
const [count = "18", seed = "7"] = rest;

/** Strategy uses what earlier sessions measured, so the replay starts with the history that the driver had then. */
async function copyEarlierSessions(sessionId: number): Promise<void> {
  const path = resolve(directory, "app.db");
  await database.execute({ sql: "VACUUM INTO ?", args: [path] });
  database.close();
  const copy = createClient({ url: `file:${path}` });
  const { rows } = await copy.execute("SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c ON c.name = 'session_id' WHERE m.type = 'table'");
  const removals = rows.map(({ name }) => ({ sql: `DELETE FROM "${name}" WHERE session_id >= ?`, args: [sessionId] }));
  await copy.batch([...removals, { sql: "DELETE FROM sessions WHERE id >= ?", args: [sessionId] }]);
  copy.close();
}

const directory = await mkdtemp(`${tmpdir()}/raceiq-engineer-replay-`);
try {
  await copyFile(resolve(source, "settings.json"), resolve(directory, "settings.json"));
  await copyEarlierSessions(Number(session.id));
  console.log(`Session ${session.id}`);
  const child = Bun.spawn([process.execPath, resolve(import.meta.dir, "run-race-engineer-replay.ts"), resolve(String(session.raw_file), ".."), count, seed, JSON.stringify(names)], {
    env: { ...process.env, DATA_DIR: directory, NODE_ENV: "production" }, stdout: "inherit", stderr: "inherit",
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => child.kill());
  process.exitCode = await child.exited;
} finally {
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
