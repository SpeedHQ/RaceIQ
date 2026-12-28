import { copyFile, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { expect, test } from "bun:test";
import { RACE_RESULT_PROCESSOR_ID } from "@raceiq/backend-core/race-results/processor";
import { ingestNativeRun, type NativeLap } from "../e2e/native-source";
import { measuredLap, strategyApi, waitForCompletedLaps } from "../support/live-session";
import { waitForPublishedLaps, withStrategyServer } from "../support/server";

test("startup skips active, missing, corrupt and mismatched recordings unchanged and still repairs the others", () => withStrategyServer(async (runtime) => {
  const api = strategyApi(runtime);
  const write = (sql: string, args: Array<string | number | null> = []) => runtime.databaseStatement(sql, args, true);
  const idOf = async (column: "car_id" | "raw_file", value: string) =>
    (await runtime.databaseStatement(`SELECT id FROM sessions WHERE ${column}=?`, [value]) as Array<{ id: number }>)[0]!.id;
  const generation = (id: number) => runtime.databaseStatement("SELECT rebuild_generation FROM strategy_session_state WHERE session_id=?", [id]);

  const unmeasuredLap: NativeLap = { fuelUsed: 0, wear: [0, 0, 0, 0] };
  await ingestNativeRun({ carId: 639, initialFuel: -1, initialWear: [-1, -1, -1, -1], laps: [unmeasuredLap, unmeasuredLap, unmeasuredLap] }, runtime.udpPort);
  await ingestNativeRun({ carId: 642, timestampMs: 300_000, laps: [measuredLap, measuredLap, measuredLap] }, runtime.udpPort);
  const measured = (await api.newestSession(642)).id;
  const unmeasured = (await api.newestSession(639)).id;
  await waitForCompletedLaps(api, measured, 3);
  // A copy of an unpublished recording cannot be repaired, because its manifest names the original session's laps.
  await waitForPublishedLaps(runtime, measured, 3);
  await runtime.crash();
  for (const id of [measured, unmeasured]) {
    await write("DELETE FROM strategy_stints WHERE session_id=?", [id]);
    await write("DELETE FROM strategy_session_state WHERE session_id=?", [id]);
  }
  const unreadable = async (name: "missing" | "active") => {
    await write("INSERT INTO sessions(game_id,car_id,track_id,ownership,raw_file,lap_detector_version) VALUES('fm-2023',?,?,'mine',?,?)", [name, name, `/${name}/recording.bin`, name]);
    const id = await idOf("car_id", name);
    await write("INSERT INTO laps(session_id,lap_number,lap_time,is_valid) VALUES(?,1,60,1)", [id]);
    return id;
  };
  const missing = await unreadable("missing");
  const active = await unreadable("active");
  await write("INSERT INTO live_captures(session_id,capture_epoch,attempt,source_path,archive_path,status) VALUES(?,'strategy-active','strategy-active','/active/recording.bin','/active/archive','recording')", [active]);

  const [source] = await runtime.databaseStatement("SELECT car_id,raw_file FROM sessions WHERE id=?", [measured]) as Array<{ car_id: string; raw_file: string }>;
  const copy = async (name: string, { carId = source!.car_id, offsetDelta = 0, corrupt = false } = {}) => {
    const rawFile = resolve(dirname(source!.raw_file), `${name}-${basename(source!.raw_file)}`);
    if (corrupt) await writeFile(rawFile, "corrupt recording");
    else await copyFile(source!.raw_file, rawFile);
    await write(`INSERT INTO sessions(game_id,car_id,track_id,ownership,source,raw_file,lap_detector_version,capture_format_version,capture_layout_version,capture_manifest_file,capture_archive_file)
      SELECT game_id,?,track_id,ownership,source,?,lap_detector_version,capture_format_version,capture_layout_version,CASE WHEN capture_manifest_file=raw_file THEN ? ELSE capture_manifest_file END,capture_archive_file FROM sessions WHERE id=?`,
    [carId, rawFile, rawFile, measured]);
    const id = await idOf("raw_file", rawFile);
    await write(`INSERT INTO laps(session_id,lap_number,lap_time,is_valid,notes,is_favorite,raw_byte_offset,raw_frame_count)
      SELECT ?,lap_number,lap_time,is_valid,notes,is_favorite,raw_byte_offset+?,raw_frame_count FROM laps WHERE session_id=?`, [id, offsetDelta, measured]);
    await write("INSERT INTO session_results(session_id,processor_version) VALUES(?,?)", [id, RACE_RESULT_PROCESSOR_ID]);
    return id;
  };
  const skipped = [missing, active, await copy("corrupt", { corrupt: true }), await copy("identity", { carId: "not-the-recorded-car" }), await copy("window", { offsetDelta: 1 })];
  const validAfterFailures = await copy("valid-after-failures");
  const stored = (id: number) => Promise.all([
    runtime.databaseStatement("SELECT id,game_id,car_id,track_id,ownership,notes,is_favorite,raw_file,lap_detector_version,capture_format_version FROM sessions WHERE id=?", [id]),
    runtime.databaseStatement("SELECT id,session_id,lap_number,lap_time,is_valid,notes,is_favorite,raw_byte_offset,raw_frame_count FROM laps WHERE session_id=? ORDER BY id", [id]),
  ]);
  const before = await Promise.all(skipped.map(stored));

  await runtime.restart();
  await runtime.waitForStrategyBackfill();
  for (const id of [measured, validAfterFailures]) {
    expect((await api.stints(id)).some(({ fuel }) => Math.abs((fuel.value ?? 0) - 0.02) < 0.00001)).toBe(true);
  }
  expect(await Promise.all(skipped.map(stored))).toEqual(before);
  for (const id of skipped) {
    expect(await api.stints(id)).toEqual([]);
    expect((await generation(id) as Array<{ rebuild_generation: string | null }>).filter((row) => row.rebuild_generation !== null)).toEqual([]);
  }
  const unsupported = await api.stints(unmeasured);
  expect(await api.completedLaps(unmeasured)).toBe(3);
  for (const { fuel, tires } of unsupported) {
    expect(fuel.value).toBeNull();
    expect(tires.map(({ value }) => value)).toEqual([null, null, null, null]);
  }
  const unmeasuredGeneration = await generation(unmeasured);
  expect(unmeasuredGeneration).toEqual([{ rebuild_generation: expect.any(String) }]);

  await runtime.restart();
  await runtime.waitForStrategyBackfill();
  expect(await api.stints(unmeasured)).toEqual(unsupported);
  expect(await generation(unmeasured)).toEqual(unmeasuredGeneration);
}), 180_000);
