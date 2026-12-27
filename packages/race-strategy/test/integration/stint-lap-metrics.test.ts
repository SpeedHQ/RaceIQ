import { afterEach, expect, test } from "bun:test";
import { needsStrategyBackfill } from "@raceiq/race-strategy-core/server/strategy-backfill";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { client } from "@raceiq/db";
import { initStrategyTestAdapters } from "../support/init";

initStrategyTestAdapters();
const sessions: number[] = [];
afterEach(async () => {
  for (const id of sessions.splice(0)) await deleteSession(id);
});

test("a completed rebuild that produced no stints is not reconstructed at startup", async () => {
  const sessionId = await insertSession("642", "5", "fm-2023", undefined, undefined, "mine");
  sessions.push(sessionId);
  expect(await needsStrategyBackfill(sessionId)).toBe(true);
  await client.execute({ sql: "INSERT INTO strategy_session_state(session_id,rebuild_generation) VALUES(?,?)", args: [sessionId, "empty-state-fixture"] });
  expect(await needsStrategyBackfill(sessionId)).toBe(false);
});
