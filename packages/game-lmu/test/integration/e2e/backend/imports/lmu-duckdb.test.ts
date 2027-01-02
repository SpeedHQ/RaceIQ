import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { DuckDBInstance } from "@duckdb/node-api";
import { db } from "@raceiq/db";
import { laps } from "@raceiq/db/schema";
import { eq } from "drizzle-orm";
import { getRecordingFrequencyHz, setRecordingFrequencyHz } from "@raceiq/game-sdk/runtime/config/recording-frequency";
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
  for await (const frame of readLMUDuckDBFrames(path, 50)) {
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

  test("keeps a lap valid when its last distance samples already belong to the next lap", async () => {
    const path = join(temporaryDirectory(), "early-reset.duckdb");
    await createLMUDuckDB(path, "(0,0),(15.06,1),(29.95,2)");

    const lap = (await readPackets(path)).filter((packet) => packet.LapNumber === 1);

    expect(assessLapRecording(lap, 15.06)).toEqual({ valid: true, reason: null });
  });

  test("keeps the real distance when a new lap begins late on track", async () => {
    const path = join(temporaryDirectory(), "garage-reset.duckdb");
    await createLMUDuckDB(path, "(0,0),(13,1),(15,2),(29.9,3)");

    const lap = (await readPackets(path)).filter((packet) => packet.LapNumber === 2);

    expect(lap[0]!.DistanceTraveled).toBeCloseTo(993.33 + 866.67, 0);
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

test.each([50, 100] as const)("imports every complete lap of a real recording as valid at %d Hz", async (frequencyHz) => {
  const previousFrequency = getRecordingFrequencyHz();
  setRecordingFrequencyHz(frequencyHz);
  try {
    const form = new FormData();
    form.append("file", new File([gunzipSync(readFileSync(MONZA_RECORDING))], "monza.duckdb"));
    form.append("ownership", "mine");

    const response = await transferRoutes.request("/api/laps/import", { method: "POST", body: form });
    const body = await response.json() as {
      packetCount: number;
      laps: { lapId: number; lapNumber: number; lapTime: number; isValid: boolean }[];
    };

    expect(response.status).toBe(200);
    expect(body.packetCount / frequencyHz).toBeCloseTo(562.1, 0);
    expect(body.laps.map((lap) => [lap.lapNumber, lap.isValid])).toEqual([
      [2, false], [3, true], [4, true], [5, true], [6, true], [7, false],
    ]);
    const validLaps = await Promise.all(body.laps.filter((lap) => lap.isValid).map(async ({ lapId, lapTime }) => {
      const row = await db.select({ sectorTimes: laps.sectorTimes }).from(laps).where(eq(laps.id, lapId)).get();
      return [lapTime, ...(row?.sectorTimes ?? [])].map((time) => Number(time.toFixed(3)));
    }));
    expect(validLaps).toEqual([
      [108.424, 33.85, 38.404, 36.17],
      [105.334, 34.175, 35.523, 35.636],
      [104.6, 33.521, 35.665, 35.414],
      [102.136, 33.163, 34.849, 34.124],
    ]);
  } finally {
    setRecordingFrequencyHz(previousFrequency);
  }
}, 30_000);
