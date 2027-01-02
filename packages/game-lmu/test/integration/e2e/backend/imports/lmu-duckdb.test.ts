import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { DuckDBInstance } from "@duckdb/node-api";
import { initServerGameAdapters } from "@raceiq/backend/test-support/games";
import { transferRoutes } from "@raceiq/backend/test-support/transfer-routes";
import { readLMUDuckDBFrames } from "@raceiq/game-lmu/import-duckdb";
import { lmuParser } from "@raceiq/game-lmu/game-parser";
import { assessLapRecording } from "@raceiq/telemetry-core/processor/lap-policy";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { temporaryDirectory, createLMUDuckDB, populateLMUDuckDB } from "@raceiq/game-lmu/test-support/duckdb";

initServerGameAdapters();

const MONZA_RECORDING = join(import.meta.dir, "../../../../fixtures/duckdb/lmu-monza-practice-2027-01-02.duckdb.gz");

describe("LMU DuckDB upload detection", () => {
test("rejects zero-lap recordings during detection", async () => {
    const path = join(temporaryDirectory(), "outlap.duckdb");
    await createLMUDuckDB(path, "(0,0)");
    const form = new FormData();
    form.append(
      "file",
      new File([readFileSync(path)], "outlap.duckdb"),
    );

    const response = await transferRoutes.request("/api/laps/detect-import", {
      method: "POST",
      body: form,
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      format: "duckdb",
      supported: false,
      message: "Recording contains no complete laps to import.",
      preview: { completedLapCount: 0 },
    });
  });

test("rejects recordings without lap-distance telemetry during detection", async () => {
    const path = join(temporaryDirectory(), "missing-lap-distance.duckdb");
    await createLMUDuckDB(path, undefined, false);
    const form = new FormData();
    form.append(
      "file",
      new File([readFileSync(path)], "missing-lap-distance.duckdb"),
    );

    const response = await transferRoutes.request("/api/laps/detect-import", {
      method: "POST",
      body: form,
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      format: "duckdb",
      supported: false,
      message: "LMU telemetry recording contains no drivable samples",
    });
  });

test("accepts WAL-backed recordings when matching sidecar is uploaded", async () => {
    const path = join(temporaryDirectory(), "pending.duckdb");
    const bootstrap = await DuckDBInstance.create(path);
    bootstrap.closeSync();

    const instance = await DuckDBInstance.create(path);
    const connection = await instance.connect();
    try {
      await connection.run("PRAGMA disable_checkpoint_on_shutdown");
      await populateLMUDuckDB(connection);
    } finally {
      connection.closeSync();
      instance.closeSync();
    }

    const walPath = `${path}.wal`;
    expect(existsSync(walPath)).toBe(true);
    const databaseBytes = readFileSync(path);

    const missingWalForm = new FormData();
    missingWalForm.append(
      "file",
      new File([databaseBytes], "pending.duckdb"),
    );
    const missingWalResponse = await transferRoutes.request(
      "/api/laps/detect-import",
      { method: "POST", body: missingWalForm },
    );
    expect(await missingWalResponse.json()).toMatchObject({
      supported: false,
      message:
        'Recording requires its matching "pending.duckdb.wal" sidecar. Select both files together.',
    });

    const completeForm = new FormData();
    completeForm.append(
      "file",
      new File([databaseBytes], "pending.duckdb"),
    );
    completeForm.append(
      "wal",
      new File([readFileSync(walPath)], "pending.duckdb.wal"),
    );
    const completeResponse = await transferRoutes.request(
      "/api/laps/detect-import",
      { method: "POST", body: completeForm },
    );
    expect(await completeResponse.json()).toMatchObject({
      format: "duckdb",
      supported: true,
      preview: { completedLapCount: 2 },
    });
  });
});

async function readPackets(path: string): Promise<TelemetryPacket[]> {
  lmuParser.createParserState();
  const packets: TelemetryPacket[] = [];
  for await (const frame of readLMUDuckDBFrames(path)) {
    const packet = lmuParser.tryParse(frame, null);
    if (packet) packets.push(packet);
  }
  return packets;
}

describe("LMU DuckDB lap distance", () => {
  test("keeps a lap valid when its Lap event lands before the next distance sample", async () => {
    const path = join(temporaryDirectory(), "stale-distance.duckdb");
    await createLMUDuckDB(path, "(0,0),(14.91,1),(29.95,2)");

    const lap = (await readPackets(path)).filter((packet) => packet.LapNumber === 2);

    expect(assessLapRecording(lap, 15.04)).toEqual({ valid: true, reason: null });
    for (let index = 1; index < lap.length; index++) {
      expect(lap[index]!.DistanceTraveled).toBeGreaterThanOrEqual(lap[index - 1]!.DistanceTraveled);
    }
  });

  test("keeps the real distance when a recording starts late in a lap", async () => {
    const path = join(temporaryDirectory(), "mid-lap-start.duckdb");
    await createLMUDuckDB(path, "(0,0),(5,1),(20,2)");
    const instance = await DuckDBInstance.create(path);
    const connection = await instance.connect();
    try {
      await connection.run('CREATE OR REPLACE TABLE "Lap Dist" AS SELECT (((range + 100) % 150) * (1000.0 / 150))::FLOAT AS value FROM range(300)');
    } finally {
      connection.closeSync();
      instance.closeSync();
    }

    const [first] = await readPackets(path);

    expect(first!.DistanceTraveled).toBeCloseTo(666.67, 1);
  });
});

test("imports every complete lap of a real recording as valid", async () => {
  const form = new FormData();
  form.append("file", new File([gunzipSync(readFileSync(MONZA_RECORDING))], "monza.duckdb"));
  form.append("ownership", "mine");

  const response = await transferRoutes.request("/api/laps/import", { method: "POST", body: form });
  const body = await response.json() as { laps: { lapNumber: number; lapTime: number; isValid: boolean }[] };

  expect(response.status).toBe(200);
  expect(body.laps.map(({ lapNumber, lapTime, isValid }) => [lapNumber, Number(lapTime.toFixed(3)), isValid])).toEqual([
    [2, 124.06, false],
    [3, 108.424, true],
    [4, 105.334, true],
    [5, 104.6, true],
    [6, 102.136, true],
    [7, 17.5, false],
  ]);
}, 30_000);
