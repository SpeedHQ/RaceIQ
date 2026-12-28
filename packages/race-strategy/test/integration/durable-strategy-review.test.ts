import { afterEach, describe, expect, test } from "bun:test";
import { initStrategyTestAdapters } from "../support/init";
import { parseForzaPacket } from "@raceiq/game-fm-2023/parser";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { insertSession, deleteSession, updateSessionCarTrack } from "@raceiq/backend-core/db/session-queries";
import { client, db } from "@raceiq/db";
import { laps } from "@raceiq/db/schema";
import {
  activateStrategyRebuild,
  closeStrategyStint,
  DurableStrategyTracker,
  getPitEstimatePage,
  getStrategyHistoryRevision,
  getStrategyStints,
  savePitEstimate,
  StintMetricAccumulator,
  STRATEGY_ALGORITHM_VERSION,
  strategyContext,
} from "@raceiq/race-strategy-core/server";

initStrategyTestAdapters();

const sessions: number[] = [];
afterEach(async () => {
  await client.execute("DROP TRIGGER IF EXISTS review_fail_stints");
  for (const id of sessions.splice(0)) await deleteSession(id);
});

function packet(fuel: number, wear = 0.1, timestamp = 1_000, lapNumber = 1): TelemetryPacket {
  const data = Buffer.alloc(331);
  data.writeInt32LE(1, 0); data.writeUInt32LE(timestamp, 4);
  data.writeInt32LE(642, 212); data.writeInt32LE(800, 220); data.writeInt32LE(5, 327);
  data.writeFloatLE(fuel, 276); data.writeFloatLE(timestamp / 10, 280);
  data.writeFloatLE(timestamp / 1_000, 292); data.writeFloatLE(timestamp / 1_000, 296);
  data.writeUInt16LE(lapNumber, 300);
  for (const offset of [311, 315, 319, 323]) data.writeFloatLE(wear, offset);
  return parseForzaPacket(data)!;
}
async function session(): Promise<number> {
  const id = await insertSession("642", "5", "fm-2023", undefined, undefined, "mine");
  sessions.push(id);
  return id;
}
const state = (sessionId: number) => ({ sessionId, gameId: "fm-2023" as const, carId: "642", trackId: "5", carPI: 800, bestLapTime: 0 });
const lapEvent = (packets: TelemetryPacket[]) => ({ lapNumber: 1, packets, lapDistStart: 0, lapTime: 60, isValid: true, classification: "pace" as const, sectors: null });

describe("durable strategy review fixes", () => {
  test("a continued segment keeps closed stints and continues ordinals", async () => {
    const id = await session();
    const tracker = new DurableStrategyTracker(() => {});
    try {
      await tracker.start(state(id), packet(0.8), "capture-a");
      await tracker.finish();
      await tracker.start(state(id), packet(0.7, 0.1, 2_000), "capture-b");
      await tracker.finish();
      const stints = await getStrategyStints(id);
      expect(stints.map((stint) => stint.ordinal).sort()).toEqual([1, 2]);
      expect(new Set(stints.map((stint) => stint.id)).size).toBe(2);
      expect(stints.every((stint) => stint.status === "completed")).toBe(true);
    } finally { await tracker.finish(); tracker.dispose(); }
  });

  test("a session that starts before its car and track are known still records its stint", async () => {
    const id = await insertSession("", "", "fm-2023", undefined, undefined, "mine");
    sessions.push(id);
    const live = { ...state(id), carId: "", trackId: "" };
    const tracker = new DurableStrategyTracker(() => {});
    try {
      await tracker.start(live, { ...packet(0.8), carId: "", trackId: "" }, "capture");
      await updateSessionCarTrack(id, "642", "5");
      Object.assign(live, { carId: "642", trackId: "5" });
      tracker.observe(packet(0.8, 0.1, 2_000));
      await tracker.finish();
      const stints = await getStrategyStints(id);
      expect(stints.map((stint) => [stint.carId, stint.trackId, stint.status])).toEqual([["642", "5", "completed"]]);
    } finally { await tracker.finish(); tracker.dispose(); }
  });

  test("finish does not hang on a lap that is never saved", async () => {
    const id = await session();
    const tracker = new DurableStrategyTracker(() => {});
    try {
      await tracker.start(state(id), packet(0.8), "capture");
      tracker.prepareLap(lapEvent([packet(0.8), packet(0.77, 0.108, 2_000)]));
      await tracker.finish();
      expect((await getStrategyStints(id))[0]?.status).toBe("completed");
    } finally { tracker.dispose(); }
  });

  test("a deterministically failing write is dropped after bounded retries", async () => {
    const id = await session();
    const tracker = new DurableStrategyTracker(() => {});
    const internals: { jobs: unknown[] } = Object(tracker);
    const jobs = () => internals.jobs.length;
    const originalError = console.error;
    console.error = () => {};
    try {
      await client.execute("CREATE TRIGGER review_fail_stints BEFORE INSERT ON strategy_stints BEGIN SELECT RAISE(ABORT,'injected write failure'); END");
      await tracker.start(state(id), packet(0.8), "capture");
      expect(jobs()).toBe(1);
      await tracker.flush();
      await tracker.flush();
      expect(jobs()).toBe(0);
    } finally {
      console.error = originalError;
      await client.execute("DROP TRIGGER IF EXISTS review_fail_stints");
      await tracker.finish(); tracker.dispose();
    }
  });

  test("lap-completed and stint-ended estimates from one packet both persist", async () => {
    const id = await session();
    const tracker = new DurableStrategyTracker(() => {});
    try {
      await tracker.start(state(id), packet(0.8), "capture");
      const first = packet(0.8);
      const last = packet(0.77, 0.108, 2_000);
      tracker.observe(first);
      tracker.observe(last);
      tracker.prepareLap(lapEvent([first, last]));
      tracker.savedLap({ sessionId: id, lapId: await insertLap(id), lapNumber: 1, lapTime: 60, isValid: true, classification: "pace", sectors: null, estimatedBestLapTime: 60 });
      await tracker.flush();
      await tracker.finish();
      const triggers = (await getPitEstimatePage(id, "fm-2023", "local-player", 25)).estimates.map((estimate) => estimate.trigger).sort();
      expect(triggers).toEqual(["lap-completed", "stint-ended"]);
    } finally { await tracker.finish(); tracker.dispose(); }
  });

  test("closing a stint that was never saved publishes no history revision", async () => {
    const id = await session();
    const acc = new StintMetricAccumulator({ ...strategyContext(packet(0.8)), id: `stint-${id}-local-player-9`, sessionId: id, driverKey: "local-player", ordinal: 9, startedAt: "2025-01-01T00:00:00.000Z" });
    const before = await getStrategyHistoryRevision("fm-2023", "local-player");
    await closeStrategyStint(acc.close("pit-visit", "observed", "2025-01-01T00:01:00.000Z"));
    expect(await getStrategyHistoryRevision("fm-2023", "local-player")).toBe(before);
    expect(await getStrategyStints(id)).toEqual([]);
  });
});

async function insertLap(sessionId: number): Promise<number> {
  const row = await db.insert(laps).values({ sessionId, lapNumber: 1, lapTime: 60, isValid: true }).returning({ id: laps.id }).get();
  return row.id;
}
