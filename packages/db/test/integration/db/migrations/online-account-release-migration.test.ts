import { expect, test } from "bun:test";
import type { Client } from "@libsql/client/sqlite3";
import { newMigratedClient, runMigrations } from "@raceiq/db/test-support/migrations";

const BEFORE = 123;
const RELEASE = 124;
const rows = async (client: Client, sql: string): Promise<unknown[]> => (await client.execute(sql)).rows.map((row) => ({ ...row }));
const owners = (client: Client) => rows(client, "SELECT id,owner_user_id AS owner FROM sessions ORDER BY id");

/** Same statements, in the same order, as `claimLocalAccountOwner`. */
async function claim(client: Client, accountId: string): Promise<void> {
  await client.execute({ sql: "UPDATE local_account_owner SET online_user_id=? WHERE id=1", args: [accountId] });
  await client.execute({ sql: `UPDATE sessions SET owner_user_id=? WHERE owner_user_id IS NULL AND ownership='mine'
    AND cloud_import_origin IS NULL AND cloud_import_lap_id IS NULL`, args: [accountId] });
}

async function oldInstall(): Promise<Client> {
  const client = await newMigratedClient(BEFORE);
  await client.execute(`INSERT INTO sessions(id,car_id,track_id,game_id,ownership,native_capture_origin,original_activity_id) VALUES
    (1,'car','track','ac-evo','mine',1,'native'),(2,'car','track','ac-evo','others',0,'friend')`);
  await client.execute("UPDATE sessions SET owner_user_id='friend-account' WHERE id=2");
  await client.execute(`INSERT INTO laps(id,session_id,lap_number,lap_time,is_valid,notes) VALUES
    (1,1,1,90.5,1,'best lap'),(2,1,2,91.5,0,'invalid lap'),(3,2,1,80.5,1,'friend lap')`);
  await client.execute(`INSERT INTO original_activity_sources(original_activity_id,source_revision,original_lap_guids_json,origin,claimable) VALUES
    ('native','revision-1','["native-lap"]','native_capture',1),('portable','revision-2','["portable-lap"]','verified_portable',0)`);
  await client.execute(`INSERT INTO original_activity_source_laps(lap_guid,original_activity_id) VALUES ('native-lap','native'),('portable-lap','portable')`);
  await claim(client, "old-account");
  await client.execute("UPDATE original_activity_sources SET owner_user_id='old-account' WHERE claimable=0");
  await client.execute("UPDATE original_activity_source_laps SET owner_user_id='old-account' WHERE lap_guid='portable-lap'");
  await client.execute(`UPDATE laps SET online_upload_result='success',online_account_id='old-account',online_idempotency_key='old-key',
    online_payload_fingerprint='fp',online_reservation_token='old-token',online_remote_job_id='old-job',online_uploaded_at='2026-09-01T00:00:00.000Z' WHERE id=1`);
  await client.execute("UPDATE laps SET online_upload_blocked_reason='legacy_request_ambiguous' WHERE id=2");
  return client;
}

test("an old install keeps its laps, and the first new account claims what the old one had", async () => {
  const client = await oldInstall();
  try {
    const lapFacts = "SELECT id,session_id,lap_number,lap_time,is_valid,notes,created_at,lap_guid FROM laps ORDER BY id";
    const before = await rows(client, lapFacts);
    expect(await runMigrations(client, RELEASE)).toBe(1);
    expect(await rows(client, lapFacts)).toEqual(before);
    expect(await owners(client)).toEqual([{ id: 1, owner: null }, { id: 2, owner: "friend-account" }]);
    expect(await rows(client, `SELECT id FROM laps WHERE COALESCE(online_upload_result,online_account_id,online_idempotency_key,online_payload_fingerprint,
      online_reservation_token,online_remote_job_id,online_uploaded_at,online_upload_blocked_reason) IS NOT NULL`)).toEqual([]);

    await claim(client, "new-account");
    expect(await owners(client)).toEqual([{ id: 1, owner: "new-account" }, { id: 2, owner: "friend-account" }]);
    expect(await rows(client, "SELECT original_activity_id AS id,owner_user_id AS owner FROM original_activity_sources ORDER BY id"))
      .toEqual([{ id: "native", owner: "new-account" }, { id: "portable", owner: "old-account" }]);
    expect(await rows(client, "SELECT lap_guid AS id,owner_user_id AS owner FROM original_activity_source_laps WHERE lap_guid IN ('native-lap','portable-lap') ORDER BY id"))
      .toEqual([{ id: "native-lap", owner: "new-account" }, { id: "portable-lap", owner: "old-account" }]);
    await expect(claim(client, "second-account")).rejects.toThrow("local account owner is immutable");
    for (const table of ["sessions", "original_activity_sources", "original_activity_source_laps"]) {
      await expect(client.execute(`UPDATE ${table} SET owner_user_id='second-account'`)).rejects.toThrow("owner is immutable");
    }
    expect(await runMigrations(client, RELEASE)).toBe(0);
  } finally {
    client.close();
  }
});

test("a dashboard protected by the old account stays protected, and a chosen method is kept", async () => {
  const implied = await oldInstall(), chosen = await oldInstall();
  try {
    await chosen.execute("INSERT INTO dashboard_auth_method(id,method) VALUES(1,'none')");
    await runMigrations(implied, RELEASE);
    await runMigrations(chosen, RELEASE);
    expect(await rows(implied, "SELECT method FROM dashboard_auth_method")).toEqual([{ method: "discord" }]);
    expect(await rows(chosen, "SELECT method FROM dashboard_auth_method")).toEqual([{ method: "none" }]);
  } finally {
    implied.close();
    chosen.close();
  }
});

test("a fresh install stays unclaimed and unprotected", async () => {
  const client = await newMigratedClient(RELEASE);
  try {
    expect(await rows(client, "SELECT online_user_id AS owner FROM local_account_owner")).toEqual([{ owner: null }]);
    expect(await rows(client, "SELECT method FROM dashboard_auth_method")).toEqual([]);
  } finally {
    client.close();
  }
});
