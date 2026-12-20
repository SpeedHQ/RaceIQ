import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initStrategyTestAdapters } from "../support/init";
import { parseForzaPacket } from "@raceiq/game-fm-2023/parser";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { encodeFrameLength, encodeMetaFrame, encodeSparseCaptureFormatFrame } from "@raceiq/capture-formats/session/framing";
import { insertSession, deleteSession } from "@raceiq/backend-core/db/session-queries";
import { client, db } from "@raceiq/db";
import { laps } from "@raceiq/db/schema";
import {
  DurableStrategyTracker,
  LAP_CONDITIONS_DERIVATION_VERSION,
  backfillLapConditions,
  getLapConditions,
  getLapConditionsBackfillProgress,
  saveLapConditions,
} from "@raceiq/race-strategy-core/server";

initStrategyTestAdapters();

const sessions: number[] = [];
const directories: string[] = [];
afterEach(async () => {
  for (const id of sessions.splice(0)) await deleteSession(id);
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

const STATE = (sessionId: number) => ({ sessionId, gameId: "fm-2023" as const, carId: "642", trackId: "5", carPI: 800, bestLapTime: 0 });

interface ForzaFrameOptions {
  fuel: number;
  wear: number;
  timestamp: number;
  lapNumber: number;
  speed?: number;
  raceTime?: number;
}

function forzaFrame(options: ForzaFrameOptions): Buffer {
  const data = Buffer.alloc(331);
  data.writeInt32LE(1, 0);
  data.writeUInt32LE(options.timestamp, 4);
  data.writeInt32LE(642, 212);
  data.writeInt32LE(800, 220);
  data.writeInt32LE(5, 327);
  data.writeFloatLE(options.speed ?? 20, 244);
  data.writeFloatLE(options.fuel, 276);
  data.writeFloatLE(options.timestamp / 10, 280);
  data.writeFloatLE(options.timestamp / 1_000, 292);
  data.writeFloatLE(options.raceTime ?? options.timestamp / 1_000, 296);
  data.writeUInt16LE(options.lapNumber, 300);
  for (const offset of [311, 315, 319, 323]) data.writeFloatLE(options.wear, offset);
  return data;
}

function encodeCapture(lapFrames: Map<number, Buffer[]>): { bytes: Buffer; offsets: Map<number, { offset: number; count: number }> } {
  const offsets = new Map<number, { offset: number; count: number }>();
  const totalFrames = [...lapFrames.values()].reduce((sum, frames) => sum + frames.length, 0);
  const parts: Buffer[] = [encodeMetaFrame(totalFrames), encodeSparseCaptureFormatFrame()];
  let offset = parts[0]!.length + parts[1]!.length;
  for (const [lapNumber, frames] of lapFrames) {
    offsets.set(lapNumber, { offset, count: frames.length });
    for (const frame of frames) {
      const prefix = encodeFrameLength(frame.length);
      parts.push(prefix, frame);
      offset += prefix.length + frame.length;
    }
  }
  return { bytes: Buffer.concat(parts), offsets };
}

async function addSession(createdAt: string, capture?: Buffer): Promise<number> {
  const id = await insertSession("642", "5", "fm-2023", undefined, undefined, "mine");
  sessions.push(id);
  await client.execute({ sql: "UPDATE sessions SET created_at=? WHERE id=?", args: [createdAt, id] });
  if (capture) {
    const directory = await mkdtemp(join(tmpdir(), "raceiq-lap-conditions-"));
    directories.push(directory);
    const rawFile = join(directory, "session.bin");
    await writeFile(rawFile, capture);
    await client.execute({ sql: "UPDATE sessions SET raw_file=?, capture_format_version=1 WHERE id=?", args: [rawFile, id] });
  }
  return id;
}

async function insertLap(sessionId: number, values: {
  lapNumber: number; lapTime: number; classification?: string | null;
  rawByteOffset?: number | null; rawFrameCount?: number | null; createdAt?: string;
}): Promise<number> {
  const row = await db.insert(laps).values({
    sessionId,
    lapNumber: values.lapNumber,
    lapTime: values.lapTime,
    isValid: true,
    classification: (values.classification ?? null) as never,
    rawByteOffset: values.rawByteOffset ?? null,
    rawFrameCount: values.rawFrameCount ?? null,
  }).returning({ id: laps.id }).get();
  if (values.createdAt) await client.execute({ sql: "UPDATE laps SET created_at=? WHERE id=?", args: [values.createdAt, row.id] });
  return row.id;
}

describe("lap conditions capture and backfill", () => {
  test("completing a lap persists one LapConditions row with compound or null, wetness, fuel and wear", async () => {
    const sessionId = await insertSession("642", "5", "fm-2023", undefined, undefined, "mine");
    sessions.push(sessionId);
    const lapId = await db.insert(laps).values({ sessionId, lapNumber: 1, lapTime: 60, isValid: true }).returning({ id: laps.id }).get();
    const first = parseForzaPacket(forzaFrame({ fuel: 0.8, wear: 0.1, timestamp: 1_000, lapNumber: 1 }))!;
    const last = parseForzaPacket(forzaFrame({ fuel: 0.6, wear: 0.2, timestamp: 2_000, lapNumber: 1 }))!;
    const tracker = new DurableStrategyTracker(() => {});
    try {
      await tracker.start(STATE(sessionId), first, "capture");
      tracker.prepareLap({ lapNumber: 1, packets: [first, last], lapDistStart: 0, lapTime: 60, isValid: true, classification: "pace", sectors: null });
      tracker.savedLap({ sessionId, lapId: lapId.id, lapNumber: 1, lapTime: 60, isValid: true, classification: "pace", sectors: null, estimatedBestLapTime: 60 });
      await tracker.flush();
    } finally { await tracker.finish(); tracker.dispose(); }
    const row = await getLapConditions(lapId.id);
    expect(row).toMatchObject({
      lapId: lapId.id,
      sessionId,
      gameId: "fm-2023",
      carId: "642",
      trackId: "5",
      pi: 800,
      lapSeconds: 60,
      valid: true,
      classification: "pace",
      compounds: [null, null, null, null],
      wetness: "unknown",
      fuelUnit: "tankFraction",
      status: "ok",
      derivationVersion: LAP_CONDITIONS_DERIVATION_VERSION,
    });
    for (const [actual, expected] of [[row!.fuelStart, 0.8], [row!.fuelEnd, 0.6]] as const) expect(actual).toBeCloseTo(expected, 5);
    expect(row!.wearStart!.map((value) => Number(value?.toFixed(3)))).toEqual([0.1, 0.1, 0.1, 0.1]);
    expect(row!.wearEnd!.map((value) => Number(value?.toFixed(3)))).toEqual([0.2, 0.2, 0.2, 0.2]);
  });

  test("backfills newest sessions first, resumes after stop, skips existing rows and marks unavailable laps", async () => {
    const olderCapture = encodeCapture(new Map([
      [1, [
        forzaFrame({ fuel: 0.8, wear: 0.1, timestamp: 1_000, lapNumber: 1 }),
        forzaFrame({ fuel: 0.78, wear: 0.11, timestamp: 2_000, lapNumber: 1 }),
      ]],
    ]));
    const older = await addSession("2026-01-01T00:00:00.000Z", olderCapture.bytes);
    for (const [lapNumber, lapTime] of [[1, 90] as const]) {
      const offset = olderCapture.offsets.get(lapNumber)!;
      await insertLap(older, { lapNumber, lapTime, rawByteOffset: offset.offset, rawFrameCount: offset.count });
    }
    const newerCapture = encodeCapture(new Map([
      [1, [
        forzaFrame({ fuel: 0.7, wear: 0.2, timestamp: 3_000, lapNumber: 1 }),
        forzaFrame({ fuel: 0.68, wear: 0.21, timestamp: 4_000, lapNumber: 1 }),
      ]],
      [2, [
        forzaFrame({ fuel: 0.6, wear: 0.3, timestamp: 5_000, lapNumber: 2 }),
        forzaFrame({ fuel: 0.58, wear: 0.31, timestamp: 6_000, lapNumber: 2 }),
      ]],
    ]));
    const newer = await addSession("2026-02-01T00:00:00.000Z", newerCapture.bytes);
    const newerOne = await insertLap(newer, {
      lapNumber: 1, lapTime: 90,
      rawByteOffset: newerCapture.offsets.get(1)!.offset, rawFrameCount: newerCapture.offsets.get(1)!.count,
    });
    await insertLap(newer, {
      lapNumber: 2, lapTime: 91,
      rawByteOffset: newerCapture.offsets.get(2)!.offset, rawFrameCount: newerCapture.offsets.get(2)!.count,
    });
    const unavailable = await insertLap(newer, { lapNumber: 3, lapTime: 92 });
    await saveLapConditions({
      lapId: newerOne,
      sessionId: newer,
      gameId: "fm-2023",
      carId: "642",
      trackId: "5",
      pi: 800,
      lapSeconds: 90,
      valid: true,
      classification: "pace",
      compounds: [null, null, null, null],
      wetness: "very-wet",
      fuelStart: 0.1,
      fuelEnd: 0.1,
      fuelUnit: "tankFraction",
      wearStart: [0, 0, 0, 0],
      wearEnd: [0, 0, 0, 0],
      recordedAt: "2026-02-01T00:00:00.000Z",
      status: "ok",
      derivationVersion: LAP_CONDITIONS_DERIVATION_VERSION,
      damaged: false,
    });
    expect(await getLapConditionsBackfillProgress()).toEqual({ pending: 3, done: false });

    const order: number[] = [];
    const first = await backfillLapConditions((sessionId) => { order.push(sessionId); }, () => order.length > 0);
    expect(order).toEqual([newer]);
    expect(first.written).toBe(1);
    expect(first.unavailable).toBe(1);
    expect(await getLapConditions(newerOne)).toMatchObject({ wetness: "very-wet" });
    expect(await getLapConditions(unavailable)).toMatchObject({ status: "unavailable", wetness: null, compounds: null });
    expect(await getLapConditionsBackfillProgress()).toEqual({ pending: 1, done: false });

    const resumed = await backfillLapConditions();
    expect(resumed.written).toBe(1);
    expect(await getLapConditionsBackfillProgress()).toEqual({ pending: 0, done: true });
    const lapOfOlder = (await db.select({ id: laps.id }).from(laps).where(eq(laps.sessionId, older)).all())[0]!.id;
    const olderConditions = await getLapConditions(lapOfOlder);
    expect(olderConditions).toMatchObject({ status: "ok", wetness: "unknown" });
    expect(olderConditions!.fuelStart).toBeCloseTo(0.8, 5);
    expect(olderConditions!.fuelEnd).toBeCloseTo(0.78, 5);

    const idle = await backfillLapConditions();
    expect(idle).toEqual({ scanned: 0, written: 0, unavailable: 0, pitStops: 0, failed: 0 });
  });

  test("backfills pit stop measurements and skips a stop on the final lap", async () => {
    const capture = encodeCapture(new Map([
      [1, [forzaFrame({ fuel: 0.8, wear: 0.10, timestamp: 1_000, lapNumber: 1 }), forzaFrame({ fuel: 0.78, wear: 0.11, timestamp: 2_000, lapNumber: 1 })]],
      [2, [forzaFrame({ fuel: 0.76, wear: 0.12, timestamp: 3_000, lapNumber: 2 }), forzaFrame({ fuel: 0.74, wear: 0.13, timestamp: 4_000, lapNumber: 2 })]],
      [3, [forzaFrame({ fuel: 0.72, wear: 0.14, timestamp: 5_000, lapNumber: 3 }), forzaFrame({ fuel: 0.70, wear: 0.15, timestamp: 6_000, lapNumber: 3 })]],
      [4, [forzaFrame({ fuel: 0.50, wear: 0.30, timestamp: 7_000, lapNumber: 4 }), forzaFrame({ fuel: 0.40, wear: 0.35, timestamp: 8_000, lapNumber: 4 })]],
      [5, [
        forzaFrame({ fuel: 0.80, wear: 0.01, timestamp: 9_000, lapNumber: 5, speed: 0, raceTime: 491 }),
        forzaFrame({ fuel: 0.80, wear: 0.01, timestamp: 9_500, lapNumber: 5, speed: 0, raceTime: 496 }),
        forzaFrame({ fuel: 0.80, wear: 0.01, timestamp: 10_000, lapNumber: 5, speed: 20, raceTime: 497 }),
      ]],
      [6, [forzaFrame({ fuel: 0.78, wear: 0.02, timestamp: 11_000, lapNumber: 6 }), forzaFrame({ fuel: 0.76, wear: 0.03, timestamp: 12_000, lapNumber: 6 })]],
      [7, [forzaFrame({ fuel: 0.74, wear: 0.04, timestamp: 13_000, lapNumber: 7 })]],
    ]));
    const sessionId = await addSession("2026-03-01T00:00:00.000Z", capture.bytes);
    const lapTimes = [90, 90, 90, 98, 107, 90, 100];
    for (let index = 0; index < lapTimes.length; index++) {
      const lapNumber = index + 1;
      const offset = capture.offsets.get(lapNumber)!;
      await insertLap(sessionId, {
        lapNumber,
        lapTime: lapTimes[index]!,
        classification: lapNumber === 4 ? "in_lap" : lapNumber === 5 ? "out_lap" : lapNumber === 7 ? "in_lap" : "pace",
        rawByteOffset: offset.offset,
        rawFrameCount: offset.count,
        createdAt: `2026-03-01T00:00:0${lapNumber}.000Z`,
      });
    }
    const counts = await backfillLapConditions();
    expect(counts.pitStops).toBe(1);
    const stops = await client.execute({ sql: "SELECT * FROM pit_stop_measurements WHERE session_id=?", args: [sessionId] });
    expect(stops.rows).toHaveLength(1);
    expect(stops.rows[0]).toMatchObject({
      session_id: sessionId,
      lap: 4,
      reference_lap_seconds: 90,
      reference_source: "stint-median",
      in_lap_seconds: 98,
      out_lap_seconds: 107,
      in_lap_loss_seconds: 8,
      out_lap_loss_seconds: 17,
      total_loss_seconds: 25,
      stationary_in: "out-lap",
    });
    expect(Number(stops.rows[0]!.fuel_added)).toBeCloseTo(0.4, 6);
    expect(Number(stops.rows[0]!.stationary_seconds)).toBeGreaterThan(0);
    expect(JSON.parse(String(stops.rows[0]!.tyres_changed))).toEqual([true, true, true, true]);
  });
});
