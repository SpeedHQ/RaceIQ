import { describe, expect, test } from "bun:test";
import type { Client } from "@libsql/client/sqlite3";
import { migrations } from "@raceiq/db/migrations";
import { bootstrap, getAppliedVersions, newClient, newMigratedClient, runMigrations } from "@raceiq/db/test-support/migrations";

const latestVersion = Math.max(...migrations.map((migration) => migration.version));
const migrationsAfter = (version: number) => migrations.filter((migration) => migration.version > version).length;

async function tableNames(client: Client): Promise<string[]> {
  const result = await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('lap_conditions','pit_stop_measurements') ORDER BY name");
  return result.rows.map((row) => String(row.name));
}

async function columns(client: Client, table: string): Promise<string[]> {
  const result = await client.execute(`PRAGMA table_info(${table})`);
  return result.rows.map((row) => String(row.name)).sort();
}

describe("v97 lap conditions migration", () => {
  test("applies cleanly to a fresh database and reruns idempotently", async () => {
    const client = newClient();
    try {
      await bootstrap(client);
      await runMigrations(client);
      expect(await getAppliedVersions(client)).toContain(97);
      expect(await tableNames(client)).toEqual(["lap_conditions", "pit_stop_measurements"]);
      expect(await columns(client, "lap_conditions")).toContain("damaged");
      expect(await columns(client, "lap_conditions")).toContain("derivation_version");
      expect(await columns(client, "pit_stop_measurements")).toContain("total_loss_seconds");
      const indexes = await client.execute("SELECT name FROM sqlite_master WHERE type='index' AND name IN ('lap_conditions_identity_wetness_idx','pit_stop_measurements_identity_idx')");
      expect(indexes.rows.map((row) => String(row.name)).sort()).toEqual(["lap_conditions_identity_wetness_idx", "pit_stop_measurements_identity_idx"]);
      expect(await runMigrations(client)).toBe(0);
      expect((await client.execute("SELECT MAX(version) AS version FROM schema_migrations")).rows[0]?.version).toBe(latestVersion);
    } finally {
      client.close();
    }
  });

  test("v98 upgrades an existing v97 database with execution tables and derived_from", async () => {
    const client = await newMigratedClient(97);
    try {
      expect(await runMigrations(client)).toBe(migrationsAfter(97));
      expect(await getAppliedVersions(client)).toContain(98);
      expect(await columns(client, "race_plans")).toContain("derived_from");
      const tables = await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('race_plan_executions','pit_lane_entries','race_strategy_states') ORDER BY name");
      expect(tables.rows.map((row) => String(row.name))).toEqual(["pit_lane_entries", "race_plan_executions", "race_strategy_states"]);
      expect(await columns(client, "pit_lane_entries")).toEqual(expect.arrayContaining(["kind", "stationary_seconds", "loss_seconds", "stop_ordinal", "penalty_seconds"]));
      expect(await runMigrations(client)).toBe(0);
    } finally {
      client.close();
    }
  });

  test("v99 upgrades an existing v98 database with the events table", async () => {
    const client = await newMigratedClient(98);
    try {
      expect(await runMigrations(client)).toBe(migrationsAfter(98));
      expect(await getAppliedVersions(client)).toContain(99);
      expect(await columns(client, "events")).toEqual(["created_at", "dedupe_key", "id", "lap", "payload", "session_id", "source", "type"]);
      expect(await runMigrations(client)).toBe(0);
    } finally {
      client.close();
    }
  });

  test("upgrades an existing v96 database without touching stored laps", async () => {
    const client = await newMigratedClient(96);
    try {
      await client.execute("INSERT INTO sessions (car_id, game_id, track_id, lap_detector_version, capture_format_version) VALUES ('642','fm-2023','5','test',1)");
      const sessionId = Number((await client.execute("SELECT id FROM sessions LIMIT 1")).rows[0]!.id);
      await client.execute({ sql: "INSERT INTO laps (session_id, lap_number, lap_time, is_valid) VALUES (?,?,?,?)", args: [sessionId, 1, 90, 1] });
      expect(await tableNames(client)).toEqual([]);
      expect(await runMigrations(client)).toBe(migrationsAfter(96));
      expect(await getAppliedVersions(client)).toContain(97);
      expect(await getAppliedVersions(client)).toContain(98);
      expect(await tableNames(client)).toEqual(["lap_conditions", "pit_stop_measurements"]);
      const lap = await client.execute("SELECT lap_number, lap_time, is_valid FROM laps");
      expect(lap.rows).toEqual([{ lap_number: 1, lap_time: 90, is_valid: 1 }]);
      const lapId = Number((await client.execute("SELECT id FROM laps LIMIT 1")).rows[0]!.id);
      await client.execute({
        sql: `INSERT INTO lap_conditions(lap_id,session_id,game_id,car_id,track_id,pi,lap_seconds,valid,classification,compounds,wetness,fuel_start,fuel_end,fuel_unit,wear_start,wear_end,recorded_at,status,derivation_version,damaged)
          VALUES(?,?,'fm-2023','642','5',800,90,1,'pace',NULL,'unknown',NULL,NULL,NULL,NULL,NULL,'2026-01-01T00:00:00.000Z','unavailable','v1',0)`,
        args: [lapId, sessionId],
      });
      expect((await client.execute({ sql: "SELECT status, damaged FROM lap_conditions WHERE lap_id=?", args: [lapId] })).rows[0]).toEqual({ status: "unavailable", damaged: 0 });
      expect(await runMigrations(client)).toBe(0);
    } finally {
      client.close();
    }
  });
});
