import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "bun:test";
import { z } from "zod";
import { strategyApi } from "../support/live-session";
import { withStrategyServer } from "../support/server";

const imported = z.object({ gameId: z.literal("lmu"), laps: z.array(z.object({ sessionId: z.number().int() })).min(1) });

test("startup rebuilds missing and outdated LMU stints from the recording once and leaves laps and notes unchanged", () => withStrategyServer(async (runtime) => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-strategy-backfill-"));
  try {
    await runtime.waitForStrategyBackfill();
    const fixture = join(directory, "lmu-history.bin");
    await promisify(execFile)("bun", [resolve(runtime.root, "apps/backend/test/support/convert-lmu-fixture.ts"),
      resolve(runtime.root, "packages/test-fixtures/artifacts/sessions/lmu-spa-iron-lynx-gte.bin.gz"), fixture]);
    const form = new FormData();
    form.append("ownership", "mine");
    form.append("file", new File([await readFile(fixture)], "lmu-history.bin", { type: "application/octet-stream" }));
    const response = await fetch(`${runtime.apiURL}/api/laps/import`, { method: "POST", body: form, signal: AbortSignal.timeout(60_000) });
    const text = await response.text();
    expect(response.ok, text).toBe(true);
    const id = imported.parse(JSON.parse(text)).laps[0]!.sessionId;

    const api = strategyApi(runtime, "lmu");
    const laps = () => runtime.databaseStatement("SELECT id,session_id,lap_number,lap_time,is_valid,notes,is_favorite,raw_byte_offset,raw_frame_count FROM laps WHERE session_id=? ORDER BY id", [id]);
    const generation = () => runtime.databaseStatement("SELECT rebuild_generation FROM strategy_session_state WHERE session_id=?", [id]);
    const restart = async () => { await runtime.restart(); await runtime.waitForStrategyBackfill(); };
    await runtime.crash();
    await runtime.databaseStatement("DELETE FROM strategy_stints WHERE session_id=?", [id], true);
    await runtime.databaseStatement("DELETE FROM strategy_session_state WHERE session_id=?", [id], true);
    await runtime.databaseStatement("UPDATE laps SET notes='keep lap note',is_favorite=1,lap_time=lap_time+0.125 WHERE session_id=?", [id], true);
    await runtime.databaseStatement("UPDATE sessions SET notes='keep session note',is_favorite=1 WHERE id=?", [id], true);
    const lapsBefore = await laps();

    await restart();
    const rebuilt = await api.stints(id);
    expect(rebuilt.some(({ completedLaps, fuel }) => completedLaps > 0 && fuel.eligibleLaps > 0)).toBe(true);
    expect(await laps()).toEqual(lapsBefore);
    expect(await runtime.databaseStatement("SELECT notes,is_favorite FROM sessions WHERE id=?", [id])).toEqual([{ notes: "keep session note", is_favorite: 1 }]);
    const firstGeneration = await generation();

    await runtime.crash();
    await restart();
    expect(await api.stints(id)).toEqual(rebuilt);
    expect(await generation()).toEqual(firstGeneration);

    await runtime.crash();
    await runtime.databaseStatement("UPDATE strategy_stints SET payload=json_remove(json_set(payload,'$.algorithmVersion','stint-metrics-v4'),'$.rateStatistics') WHERE session_id=?", [id], true);
    await restart();
    const upgraded = await api.stints(id);
    expect(upgraded.every(({ rateStatistics }) => rateStatistics != null)).toBe(true);
    expect(upgraded.some(({ fuel }) => fuel.eligibleLaps > 0)).toBe(true);
    expect(await laps()).toEqual(lapsBefore);
    expect(await generation()).not.toEqual(firstGeneration);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}), 180_000);
