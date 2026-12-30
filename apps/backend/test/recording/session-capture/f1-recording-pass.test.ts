import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { client } from "@raceiq/db";
import { readZip } from "@raceiq/backend-core/archive/bounded-unzip";
import { deleteSession, enqueueSessionCaptureSplit } from "@raceiq/backend-core/db/session-queries";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { recomputeLapInsights } from "@raceiq/backend-core/lap-analysis/metrics-store";
import { isCompactRecording } from "@raceiq/backend-core/session-capture/recording-pass";
import { startRecordingDirectoryMove } from "@raceiq/backend-core/session-capture/relocate-recordings";
import { reprocessSession } from "@raceiq/backend-core/session-capture/reprocess";
import { runSessionDownsampleNow } from "@raceiq/backend-core/session-capture/session-downsample";
import { runSessionCaptureSplitQueueOnce } from "@raceiq/backend-core/session-capture/split-manager";
import { enableParserInstrumentation, getParserInstrumentation, resetParserInstrumentation } from "@raceiq/backend-core/session-capture/test-instrumentation";
import { isCompactCaptureFile } from "@raceiq/capture-formats/session/compact-reader";
import { readStoredFile } from "@raceiq/capture-formats/session/stored-file";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { backfillLapConditions, backfillSessionStrategies, registerRaceStrategyFeature } from "@raceiq/race-strategy-core/server";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { initServerGameAdapters } from "../../../src/games/init";
import { buildLapsZip, importLapsZip } from "../../../src/laps/archive";
import { settledRecordingDirectoryMove } from "../../support/recording-directory-move";
import { addArrivalTimes, derivedRows, importEarlyPitStop, importF1Sessions, readableContent, recordingSize, runPass, storedSession } from "../../support/session-capture/f1-recording";

initGameAdapters();
initServerGameAdapters();
registerRaceStrategyFeature();
registerDriverProfileLapNotifier(() => {});

const created = new Set<number>();
const ONE_CONVERTED = { compact: 1, kept: 0, failed: 0, missing: 0, postponed: 0 };
const NOTHING_TO_DO = { compact: 0, kept: 0, failed: 0, missing: 0, postponed: 0 };

afterEach(async () => {
  enableParserInstrumentation(false);
  for (const id of created) await deleteSession(id);
  created.clear();
});

async function importOne(): Promise<number> {
  const [id] = await importF1Sessions(1);
  created.add(id!);
  return id!;
}

async function splitIntoLaps(id: number): Promise<void> {
  await enqueueSessionCaptureSplit(id);
  while (await runSessionCaptureSplitQueueOnce(new Set([id])));
  expect((await storedSession(id)).captureLayoutVersion).toBe(1);
}

/** Earlier releases kept each session as one file, with or without lap files, or as gzip lap files only. */
const LAYOUTS: Record<string, (id: number) => Promise<void>> = {
  "one file": async () => {},
  "one gzip file with arrival times": async (id) => {
    await addArrivalTimes(id);
    const { rawFile } = await storedSession(id);
    await writeFile(`${rawFile}.gz`, gzipSync(await readFile(rawFile!)));
    await rm(rawFile!);
    await client.execute({ sql: "UPDATE sessions SET raw_file=? WHERE id=?", args: [`${rawFile}.gz`, id] });
  },
  "one file and lap files": splitIntoLaps,
  "gzip lap files": async (id) => {
    await runPass();
    const directory = dirname((await storedSession(id)).rawFile!);
    for (const name of await readdir(directory)) {
      const path = join(directory, name);
      if (!await isCompactCaptureFile(Bun.file(path))) continue;
      const bytes = [];
      for await (const part of readStoredFile(path)) bytes.push(part);
      await writeFile(path, gzipSync(Buffer.concat(bytes)));
    }
    expect(await isCompactRecording(await storedSession(id))).toBeFalse();
  },
};

describe("an F1 session recorded by an earlier release", () => {
  test.each(Object.keys(LAYOUTS))("shrinks and opens the same when it was stored as %s", async (layout) => {
    const id = await importOne();
    await LAYOUTS[layout]!(id);
    const before = await readableContent(id);
    const bytesBefore = await recordingSize(id);
    const filesBefore = (await storedSession(id)).rawFile!;
    expect(before.laps[0]!.telemetry!.length).toBeGreaterThan(1000);

    expect(await runPass()).toEqual(ONE_CONVERTED);

    expect(Bun.deepEquals(await readableContent(id), before)).toBeTrue();
    expect(await recordingSize(id)).toBeLessThan(bytesBefore * 0.75);
    expect(existsSync(filesBefore)).toBeFalse();
    expect(await isCompactRecording(await storedSession(id))).toBeTrue();
  }, 60_000);

  test("gets the same conditions, stints and insights as from a fresh calculation, reading the recording once", async () => {
    const id = await importOne();
    const { packets, laps } = await readableContent(id);
    const lapId = laps[0]!.id;
    await backfillLapConditions();
    await backfillSessionStrategies(() => {});
    await recomputeLapInsights(lapId);
    const fresh = await derivedRows(id);
    expect(fresh.conditions).toMatchObject([{ status: "ok" }]);
    expect(fresh.stints.length).toBeGreaterThan(0);
    expect(fresh.insights).toHaveLength(1);
    await client.batch([
      { sql: "UPDATE lap_conditions SET derivation_version='old', fuel_start=1, wetness=NULL WHERE session_id=?", args: [id] },
      { sql: "UPDATE strategy_stints SET payload=replace(payload, 'f1-2025-udp@3', 'f1-2025-udp@2') WHERE session_id=?", args: [id] },
      { sql: "UPDATE lap_metrics SET insights='[]', segment_stats='[]' WHERE lap_id=?", args: [lapId] },
    ], "write");
    expect(await derivedRows(id)).not.toEqual(fresh);

    enableParserInstrumentation();
    resetParserInstrumentation();
    expect(await runPass()).toEqual(ONE_CONVERTED);
    expect(getParserInstrumentation().sourceFramesScanned).toBe(packets);

    expect(await derivedRows(id)).toEqual(fresh);
    resetParserInstrumentation();
    await backfillLapConditions();
    await backfillSessionStrategies(() => {});
    expect(await runPass()).toEqual(NOTHING_TO_DO);
    expect(getParserInstrumentation().sourceFramesScanned).toBe(0);
  }, 60_000);

  test.each(["without earlier conditions", "with conditions of an older version"])("measures an early pit stop like the regular backfill, %s", async (start) => {
    const ids = await importEarlyPitStop();
    for (const id of ids) created.add(id);
    const measuredRows = async () => {
      const rows = [];
      for (const id of ids) {
        const { conditions, stops } = await derivedRows(id);
        rows.push({ conditions, stops });
      }
      // The pace model weighs laps by their age, so the last digits depend on when it runs.
      return JSON.parse(JSON.stringify(rows, (_, value) => (typeof value === "number" ? Number(value.toFixed(9)) : value))) as typeof rows;
    };
    await backfillLapConditions();
    const fresh = await measuredRows();
    expect(fresh.flatMap(({ stops }) => stops)).toHaveLength(1);
    await client.execute("DELETE FROM pit_stop_measurements");
    await client.execute(start === "without earlier conditions"
      ? "DELETE FROM lap_conditions"
      : "UPDATE lap_conditions SET derivation_version='old', lap_seconds=lap_seconds+30");
    expect(await runPass()).toEqual({ ...NOTHING_TO_DO, compact: ids.length });
    expect(await measuredRows()).toEqual(fresh);
  }, 120_000);

  test("stays as it is when the new files would not be smaller, but still gets new conditions", async () => {
    const id = await importOne();
    await client.execute({ sql: "UPDATE lap_conditions SET derivation_version='old', fuel_start=1 WHERE session_id=?", args: [id] });
    const session = await storedSession(id);
    const size = Bun.file(session.rawFile!).size;
    // A hundred sessions that use the same file each account for a hundredth of it.
    await client.execute({
      sql: `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<99)
        INSERT INTO sessions(car_id, track_id, game_id, raw_file) SELECT car_id, track_id, game_id, raw_file FROM sessions, n WHERE id=?`,
      args: [id],
    });
    expect(await runPass()).toEqual({ ...NOTHING_TO_DO, kept: 1 });
    expect(await storedSession(id)).toEqual(session);
    expect(Bun.file(session.rawFile!).size).toBe(size);
    expect((await derivedRows(id)).conditions).not.toMatchObject([{ fuel_start: 1 }]);
    expect(await runPass()).toEqual(NOTHING_TO_DO);
    await client.execute({ sql: "DELETE FROM sessions WHERE raw_file=? AND id<>?", args: [session.rawFile, id] });
  }, 60_000);

  test("keeps a file that another session still uses until both are converted", async () => {
    const id = await importOne();
    const { rawFile } = await storedSession(id);
    const other = Number((await client.execute({ sql: "INSERT INTO sessions(car_id, track_id, game_id, raw_file) SELECT car_id, track_id, game_id, raw_file FROM sessions WHERE id=? RETURNING id", args: [id] })).rows[0]!.id);
    created.add(other);
    await client.execute({ sql: "INSERT INTO laps(session_id, lap_number, lap_time, raw_byte_offset, raw_frame_count) SELECT ?, lap_number, lap_time, raw_byte_offset, raw_frame_count FROM laps WHERE session_id=?", args: [other, id] });
    const before = await readableContent(other);
    let passes = 0;
    await runPass({ shouldStop: () => passes++ === 1 });
    expect(await isCompactRecording(await storedSession(id))).toBeTrue();
    expect(existsSync(rawFile!)).toBeTrue();
    expect(Bun.deepEquals(await readableContent(other), before)).toBeTrue();
    expect(await runPass()).toEqual(ONE_CONVERTED);
    expect(existsSync(rawFile!)).toBeFalse();
    expect(Bun.deepEquals(await readableContent(other), before)).toBeTrue();
  }, 60_000);
});

describe("a converted F1 session", () => {
  test("exports the same recording as before, and the export imports again", async () => {
    const id = await importOne();
    await splitIntoLaps(id);
    const [lap] = (await readableContent(id)).laps;
    const exportedCapture = async () => {
      const { bytes } = await buildLapsZip([lap!.id]);
      const files = await readZip(bytes);
      const capture = Object.keys(files).find((name) => name.endsWith(".bin.gz"))!;
      return { zip: bytes, capture: gunzipSync(files[capture]!) };
    };
    const before = await exportedCapture();
    await runPass();
    const after = await exportedCapture();
    expect(after.capture.equals(before.capture)).toBeTrue();

    const { laps: [imported] } = await importLapsZip(after.zip);
    created.add(imported!.sessionId);
    const [copy] = (await readableContent(imported!.sessionId)).laps;
    expect(copy!.telemetry!.length).toBe(lap!.telemetry!.length);
    expect(copy!.telemetry!.at(-1)).toEqual({ ...lap!.telemetry!.at(-1)!, sessionUID: copy!.telemetry!.at(-1)!.sessionUID });
  }, 60_000);

  test("keeps its laps readable when a reprocess moves their boundaries", async () => {
    const id = await importOne();
    await runPass();
    const before = await readableContent(id);
    // An earlier release ended this lap too soon.
    await client.execute({ sql: "UPDATE laps SET raw_frame_count=raw_frame_count-500 WHERE session_id=?", args: [id] });
    await reprocessSession(id);
    const after = await readableContent(id);
    expect({ packets: after.packets, sha256: after.sha256 }).toEqual({ packets: before.packets, sha256: before.sha256 });
    expect(Bun.deepEquals(after.laps[0]!.telemetry, before.laps[0]!.telemetry)).toBeTrue();
    expect(await isCompactRecording(await storedSession(id))).toBeTrue();
  }, 60_000);

  test("with a lap that has no packets gets lost lap files back, and is not written again after that", async () => {
    const id = await importOne();
    const { laps: [before] } = await readableContent(id);
    await client.execute({ sql: `INSERT INTO laps(session_id, lap_number, lap_time, raw_byte_offset)
      SELECT session_id, 99, 0, raw_byte_offset FROM laps WHERE session_id=?`, args: [id] });
    expect(await runPass()).toEqual(ONE_CONVERTED);
    // An earlier version saved this outcome for such a session.
    await client.execute({ sql: "UPDATE recording_passes SET outcome='kept' WHERE session_id=?", args: [id] });
    await client.execute({ sql: "UPDATE laps SET capture_chunk_id=NULL WHERE session_id=?", args: [id] });
    expect(await runPass()).toEqual(ONE_CONVERTED);
    const { rawFile } = await storedSession(id);
    expect((await readableContent(id)).laps[0]!.telemetry!.length).toBe(before!.telemetry!.length);
    expect(await runPass()).toEqual(NOTHING_TO_DO);
    expect(await runPass()).toEqual(NOTHING_TO_DO);
    expect((await storedSession(id)).rawFile).toBe(rawFile);
  }, 60_000);

  test("can be stored at a lower rate and stays compact", async () => {
    const id = await importOne();
    await addArrivalTimes(id);
    await runPass();
    const full = await readableContent(id);
    const bytes = await recordingSize(id);
    expect(await runSessionDownsampleNow({ mode: "all", targetHz: 50 })).toMatchObject({ convertedFiles: 1, failed: [] });
    const lower = await readableContent(id);
    expect(lower.packets).toBeLessThan(full.packets * 0.95);
    expect(await isCompactRecording(await storedSession(id))).toBeTrue();
    const lowerBytes = await recordingSize(id);
    expect(lowerBytes).toBeLessThan(bytes);
    expect((await readdir(dirname(dirname((await storedSession(id)).rawFile!)))).filter((name) => name.includes("downsample"))).toEqual([]);
    expect(await runPass()).toEqual(ONE_CONVERTED);
    expect(Bun.deepEquals(await readableContent(id), lower)).toBeTrue();
    expect(await recordingSize(id)).toBe(lowerBytes);
  }, 60_000);

  test("opens the same after its folder moves", async () => {
    const id = await importOne();
    await runPass();
    const before = await readableContent(id);
    const previous = loadSettings().recordingDirectory;
    const destination = await mkdtemp(join(tmpdir(), "raceiq-f1-moved-"));
    try {
      await startRecordingDirectoryMove(destination);
      expect((await settledRecordingDirectoryMove()).state).toBe("complete");
      expect((await storedSession(id)).rawFile!.startsWith(loadSettings().recordingDirectory!)).toBeTrue();
      expect(basename(loadSettings().recordingDirectory!)).toBe(basename(destination));
      expect(Bun.deepEquals(await readableContent(id), before)).toBeTrue();
      const { rawFile } = await storedSession(id);
      await runPass();
      expect((await storedSession(id)).rawFile).toBe(rawFile);
    } finally {
      await deleteSession(id);
      created.delete(id);
      saveSettings({ ...loadSettings(), recordingDirectory: previous });
      await rm(destination, { recursive: true, force: true });
    }
  }, 60_000);
});
