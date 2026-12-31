import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rename } from "node:fs/promises";
import { getLapSliceSource } from "@raceiq/backend-core/db/lap-range-queries";
import { getLapSliceIndex, saveLapSliceIndex } from "@raceiq/backend-core/db/lap-slice-index-queries";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { _telemetryCacheForTest, onLapCacheInvalidated } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { runUserCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
import { client } from "@raceiq/db";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { decodeSemanticLapTelemetry, SEMANTIC_REPLAY_MEDIA_TYPE, type ReplayWindowReadyLap, type ReplayWindowResponse } from "@raceiq/lap-replay-contracts";
import { lapWorkerJobs } from "@raceiq/lap-replay/server/lap-worker-jobs";
import { prepareSpectateLap } from "@raceiq/lap-replay/test-support/spectate-replay";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { installWorkerPool, runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { initServerGameAdapters } from "../../../src/games/init";
import { lapRoutes } from "../../../src/routes/laps/index";
import { createBackendWorkerPool } from "../../../src/worker-pool/create";
import { multiplySlicedLaps } from "../../support/session-capture/multiply-sliced-laps";
import { prepareCapture, type PreparedRecording } from "../../support/session-capture/prepared-captures";
import type { RecordedCapture } from "../../support/session-capture/record-capture";

initGameAdapters();
initServerGameAdapters();

const captures: RecordedCapture[] = [];
let pool: ReturnType<typeof createBackendWorkerPool>;

beforeAll(() => {
  pool = createBackendWorkerPool({ size: 2 });
  installWorkerPool(pool);
});

afterAll(async () => {
  runWorkerJobsInline(null);
  for (const capture of captures) await capture.dispose();
  installWorkerPool(null);
  await pool.close();
});

async function prepareSliced(recording: PreparedRecording) {
  const capture = await prepareCapture(recording);
  captures.push(capture);
  await runUserCompressionNow();
  return { capture, lapIds: capture.laps.map(({ lapId }) => lapId) };
}

const post = (body: unknown, signal?: AbortSignal) => lapRoutes.request("/api/laps/replay-window", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body), signal,
});

async function readWindow(ids: readonly number[], axis: "time" | "position", start: number, end: number): Promise<ReplayWindowResponse> {
  const response = await post({ ids, axis, start, end });
  if (response.status !== 200) throw new Error(await response.text());
  return await response.json() as ReplayWindowResponse;
}

function decode({ count, channels }: ReplayWindowReadyLap) {
  const floats = (value: string) => {
    const bytes = Uint8Array.from(Buffer.from(value, "base64"));
    return new Float32Array(bytes.buffer);
  };
  const decoded = {
    timeS: floats(channels.timeS), fraction: floats(channels.fraction), x: floats(channels.x), y: floats(channels.y), z: floats(channels.z),
    yaw: floats(channels.yaw), speed: floats(channels.speed), throttle: Buffer.from(channels.throttle, "base64"), brake: Buffer.from(channels.brake, "base64"),
  };
  for (const channel of Object.values(decoded)) expect(channel.length).toBe(count);
  return decoded;
}

const placed = ({ PositionX, PositionZ }: TelemetryPacket) => PositionX !== 0 || PositionZ !== 0;

function lapShape(packets: TelemetryPacket[]) {
  const first = packets[0]!.DistanceTraveled, last = packets.at(-1)!.DistanceTraveled;
  return { fraction: (packet: TelemetryPacket) => (packet.DistanceTraveled - first) / (last - first) };
}

/** The same lap as the replay of laps A and B shows it. */
async function spectateSamples(gameId: GameId, lapId: number) {
  const response = await lapRoutes.request(`/api/laps/${lapId}/semantic-telemetry`, { headers: { "X-Game-Id": gameId, Accept: SEMANTIC_REPLAY_MEDIA_TYPE } });
  expect(response.status).toBe(200);
  return prepareSpectateLap(decodeSemanticLapTelemetry(await response.json() as never)).samples;
}

async function expectRecordedSamples(gameId: GameId, lapId: number, window: ReplayWindowResponse) {
  const lap = window.laps.find((candidate) => candidate.lapId === lapId)!;
  if (lap.status !== "ready") throw new Error(`Lap ${lapId}: ${lap.reason}`);
  const samples = decode(lap);
  const whole = (await getLapById(lapId))!;
  expect(lap.lapTime).toBe(whole.lapTime);
  const { fraction } = lapShape(whole.telemetry);
  const replay = await spectateSamples(gameId, lapId);
  const byTime = new Map(replay.map((sample) => [Math.fround(sample.time), sample]));
  let packetIndex = 0;
  const numbers: number[] = [];
  for (let index = 0; index < lap.count; index++) {
    const shown = byTime.get(samples.timeS[index]!);
    expect(shown).toBeDefined();
    const { x, y, z, yaw, speed } = { x: samples.x[index]!, y: samples.y[index]!, z: samples.z[index]!, yaw: samples.yaw[index]!, speed: samples.speed[index]! };
    const values = shown!.values as Record<string, number>;
    expect([x, y, z, yaw]).toEqual(["motion.position-x", "motion.position-y", "motion.position-z", "motion.yaw"].map((id) => Math.fround(values[id]!)));
    const matches = (packet: TelemetryPacket) => Math.fround(packet.PositionX) === x && Math.fround(packet.PositionY) === y && Math.fround(packet.PositionZ) === z && Math.fround(packet.Yaw) === yaw
      && Math.fround(packet.Speed) === speed && packet.Accel === samples.throttle[index] && packet.Brake === samples.brake[index] && Math.fround(fraction(packet)) === samples.fraction[index];
    while (packetIndex < whole.telemetry.length && !matches(whole.telemetry[packetIndex]!)) packetIndex++;
    expect(packetIndex).toBeLessThan(whole.telemetry.length);
    numbers.push(packetIndex);
    if (index > 0) expect(samples.timeS[index]!).toBeGreaterThanOrEqual(samples.timeS[index - 1]!);
  }
  return { samples, count: lap.count, whole, replay, numbers };
}

for (const [gameId, name] of [["f1-2025", "f1-2025-2026-04-22T11-42-43-029Z"], ["fm-2023", "fm-2023-with-pitting"]] as const) {
  describe(gameId, () => {
    let allLapIds: number[];
    /** Without the Forza lap whose clock restarts at the green light; its replay ends there. */
    let lapIds: number[];
    beforeAll(async () => {
      ({ lapIds: allLapIds } = await prepareSliced(name));
      const sources = await Promise.all(allLapIds.map((lapId) => getLapSliceSource(lapId)));
      expect(sources).not.toContain(null);
      lapIds = allLapIds.filter((_, index) => sources[index]!.index.facts.largestClockRollback === 0);
      expect(lapIds.length).toBeGreaterThan(1);
    }, 240_000);

    test("a slice index built under another parser version is not used", async () => {
      const lapId = lapIds[0]!;
      const { payload, ...key } = (await getLapSliceIndex(lapId))!;
      const revised = key.parserVersion.replace("#3", "#2");
      expect(revised === key.parserVersion).toBe(gameId !== "f1-2025");
      await saveLapSliceIndex(lapId, { ...key, parserVersion: gameId === "f1-2025" ? revised : `${key.parserVersion}-old` }, payload, null);
      try {
        expect(await getLapSliceSource(lapId)).toBeNull();
      } finally {
        await saveLapSliceIndex(lapId, key, payload, null);
      }
      expect(await getLapSliceSource(lapId)).not.toBeNull();
    });

    test("RB1: a time window holds recorded packets on the clock of the A and B replay", async () => {
      const window = await readWindow(lapIds, "time", 20, 25);
      expect(window).toMatchObject({ axis: "time", start: 20, end: 25 });
      expect(window.laps.map(({ lapId }) => lapId)).toEqual(lapIds);
      for (const lapId of lapIds) {
        const { samples, count, replay } = await expectRecordedSamples(gameId, lapId, window);
        const inside = samples.timeS.filter((time) => time >= 20 && time <= 25).length;
        expect(count - inside).toBeLessThanOrEqual(2);
        if (replay.at(-1)!.time > 25) expect(samples.timeS.at(-1)!).toBeGreaterThan(25);
        if (replay[0]!.time < 20) expect(samples.timeS[0]!).toBeLessThan(20);
        expect(inside).toBeGreaterThan(60);
        expect(inside).toBeLessThanOrEqual(103);
      }
    }, 120_000);

    test("RB1: windows at both ends of the lap, in time and position", async () => {
      const opening = await readWindow(allLapIds, "time", 0, 2);
      for (const lapId of allLapIds) expect((await expectRecordedSamples(gameId, lapId, opening)).samples.timeS[0]).toBe(0);
      for (const [start, end] of [[0, 0.05], [0.4, 0.45], [0.95, 1]] as const) {
        const window = await readWindow(lapIds, "position", start, end);
        for (const lapId of lapIds) {
          const { samples, count } = await expectRecordedSamples(gameId, lapId, window);
          expect(count).toBeGreaterThanOrEqual(2);
          expect(Math.min(...samples.fraction)).toBeLessThanOrEqual(start === 0 ? 0 : start);
          expect(Math.max(...samples.fraction)).toBeGreaterThanOrEqual(end === 1 ? 1 : end);
        }
      }
    }, 120_000);

    test("RB2: sliced laps are read without decoding a whole lap", async () => {
      const wholeLaps: number[] = [];
      const stop = onLapCacheInvalidated((lapId) => { wholeLaps.push(lapId); });
      runWorkerJobsInline(lapWorkerJobs);
      _telemetryCacheForTest.clear();
      try {
        await readWindow(lapIds, "time", 20, 25);
        await readWindow(lapIds, "position", 0.4, 0.45);
      } finally {
        runWorkerJobsInline(null);
        stop();
      }
      expect(wholeLaps).toEqual([]);
    }, 120_000);

    test("B1: laps without slices give the same response", async () => {
      const windows = () => Promise.all([readWindow(allLapIds, "time", 20, 25), readWindow(allLapIds, "position", 0.4, 0.45), readWindow(allLapIds, "time", 0, 6)]);
      const sliced = await windows();
      const list = lapIds.join(",");
      const { columns, rows } = await client.execute(`SELECT * FROM lap_slice_indexes WHERE lap_id IN (${list})`);
      await client.execute(`DELETE FROM lap_slice_indexes WHERE lap_id IN (${list})`);
      try {
        expect(await windows()).toEqual(sliced);
      } finally {
        for (const row of rows) await client.execute({ sql: `INSERT INTO lap_slice_indexes (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`, args: columns.map((column) => row[column]!) });
      }
    }, 120_000);

    test("B2: a lap that ended before the window is ready and empty", async () => {
      const window = await readWindow(lapIds, "time", 3000, 3010);
      for (const lap of window.laps) expect(lap).toMatchObject({ status: "ready", count: 0, channels: { timeS: "", throttle: "" } });
    }, 60_000);
  });
}

test("B4: a game without world positions reports no-position", async () => {
  const { lapIds } = await prepareSliced("iracing-navarra-mx5-2026-10-19");
  const window = await readWindow(lapIds, "time", 5, 8);
  expect(window.laps).toEqual(lapIds.map((lapId) => ({ lapId, status: "unavailable", reason: "no-position" })));
  expect((await getLapById(lapIds[0]!))!.telemetry.some(placed)).toBe(false);
}, 240_000);

test("B6: invalid requests are refused with a readable error", async () => {
  const [f1, forza] = captures as [RecordedCapture, RecordedCapture];
  const id = f1.laps[0]!.lapId;
  const valid = { ids: [id], axis: "time", start: 0, end: 5 };
  for (const body of [
    { ...valid, ids: [id, forza.laps[0]!.lapId] }, { ...valid, ids: [id, id] }, { ...valid, ids: [] }, { ...valid, ids: Array.from({ length: 101 }, (_, index) => index + 1) },
    { ...valid, end: 31 }, { ...valid, start: 5, end: 5 }, { ...valid, start: 6 }, { ...valid, start: -1 }, { ...valid, axis: "lap" },
    { ...valid, axis: "position", start: 0.1, end: 0.4 }, { ...valid, axis: "position", start: 0.9, end: 1.1 }, "{",
  ]) {
    const response = await post(body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: expect.any(String) });
  }
}, 60_000);

test("RB4: an aborted request is cancelled and the next one works", async () => {
  const lapIds = captures[0]!.laps.map(({ lapId }) => lapId);
  const abort = new AbortController();
  abort.abort();
  expect((await post({ ids: lapIds, axis: "time", start: 10, end: 15 }, abort.signal)).status).toBe(408);
  expect((await readWindow(lapIds, "time", 10, 15)).laps).toHaveLength(lapIds.length);
}, 60_000);

test("RB5, B5: 100 laps in request order, with a deleted and a damaged one left out", async () => {
  const capture = captures[1]!;
  const lapIds = capture.laps.map(({ lapId }) => lapId);
  const [damagedLap, ...sources] = lapIds as [number, ...number[]];
  const copies = await multiplySlicedLaps(capture, sources, 98);
  const missing = 987_654_321;
  const ids = [missing, ...copies.toReversed(), damagedLap];
  const { path } = capture.laps.find(({ lapId }) => lapId === damagedLap)!;
  await rename(path, `${path}.away`);
  try {
    const window = await readWindow(ids, "position", 0.4, 0.45);
    expect(window.laps.map(({ lapId }) => lapId)).toEqual(ids);
    expect(window.laps[0]).toEqual({ lapId: missing, status: "unavailable", reason: "not-found" });
    expect(window.laps.at(-1)).toEqual({ lapId: damagedLap, status: "unavailable", reason: "unreadable" });
    expect(window.laps.slice(1, -1).every((lap) => lap.status === "ready" && lap.count > 0)).toBe(true);
  } finally {
    await rename(`${path}.away`, path);
  }
}, 240_000);
