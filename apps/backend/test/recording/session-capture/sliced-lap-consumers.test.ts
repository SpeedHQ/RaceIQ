import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Worker } from "node:worker_threads";
import { lapClockSeconds } from "@raceiq/analysis-core/racing/laps/lap-clock";
import { cornerPassage } from "@raceiq/assistant/ai/compare-evidence";
import { BRAKE_ONSET_THRESHOLD, computeCornerMetrics } from "@raceiq/assistant/ai/corner-data";
import { createCompareCornerTool } from "@raceiq/assistant/mastra/tools/compare-corner";
import { lapEvidenceTools } from "@raceiq/assistant/mastra/tools/lap-evidence";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { runLapRangeJob } from "@raceiq/backend-core/db/lap-range-fan-out";
import { getLapSliceSource, readLapRange } from "@raceiq/backend-core/db/lap-range-queries";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheGet, _telemetryCacheForTest } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { runUserCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
import { client } from "@raceiq/db";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { alignedLapSetToken, type AlignedLapSetInput, type AlignedLapSetResult } from "@raceiq/lap-replay/server/lap-job-tokens";
import { lapWorkerJobs } from "@raceiq/lap-replay/server/lap-worker-jobs";
import type { GameId } from "@raceiq/shared/games/ids";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import { installWorkerPool, runWorkerJob } from "@raceiq/worker-pool/client";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { initServerGameAdapters } from "../../../src/games/init";
import { createBackendWorkerPool } from "../../../src/worker-pool/create";
import { nestedProbe, speedProbeJob } from "../../support/session-capture/lap-range-jobs";
import { recordCapture, recordingFrames, type RecordedCapture } from "../../support/session-capture/record-capture";

initGameAdapters();
initServerGameAdapters();

type Pool = ReturnType<typeof createBackendWorkerPool>;
const alignedLapSetJob = lapWorkerJobs.find(({ token }) => token.name === alignedLapSetToken.name) as WorkerJob<AlignedLapSetInput, AlignedLapSetResult>;
const SESSIONS = "packages/test-fixtures/artifacts/sessions";
const segments = [
  { type: "corner", name: "Première", startFrac: 0.2, endFrac: 0.26, number: 4 },
  { type: "straight", name: "", startFrac: 0.26, endFrac: 0.6 },
  { type: "corner", name: "Hairpin", startFrac: 0.6, endFrac: 0.67, number: 5 },
] as unknown as NamedSegment[];
const compareCorner = createCompareCornerTool({ resolveSegments: async () => segments, resolveCorners: async () => [] });

let pool: Pool;
let probePool: Pool | null = null;
const captures: RecordedCapture[] = [];

beforeAll(() => {
  pool = createBackendWorkerPool({ size: 2 });
  installWorkerPool(pool);
});

afterEach(async () => {
  installWorkerPool(pool);
  await probePool?.close();
  probePool = null;
});

afterAll(async () => {
  for (const capture of captures) await capture.dispose();
  installWorkerPool(null);
  await pool.close();
});

function installProbePool(): void {
  probePool = createBackendWorkerPool({ size: 2, createWorker: () => new Worker(new URL("../../support/session-capture/lap-range-worker.ts", import.meta.url)) });
  installWorkerPool(probePool);
}

async function record(gameId: GameId, name: string, lapLimit: number): Promise<number[]> {
  const capture = await recordCapture(gameId, recordingFrames(gameId, `${SESSIONS}/${name}/fixture.json`), { lapLimit });
  captures.push(capture);
  await runUserCompressionNow();
  return capture.laps.map(({ lapId }) => lapId);
}

/** Run with the laps' slice indexes hidden, which is how laps saved before slicing look. */
async function withoutSlices<Value>(lapIds: readonly number[], run: () => Promise<Value>): Promise<Value> {
  const list = lapIds.join(",");
  const { columns, rows } = await client.execute(`SELECT * FROM lap_slice_indexes WHERE lap_id IN (${list})`);
  await client.execute(`DELETE FROM lap_slice_indexes WHERE lap_id IN (${list})`);
  _telemetryCacheForTest.clear();
  try {
    return await run();
  } finally {
    for (const row of rows) await client.execute({ sql: `INSERT INTO lap_slice_indexes (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`, args: columns.map((column) => row[column]!) });
    _telemetryCacheForTest.clear();
  }
}

type ToolRun = { execute: (input: never, context: never) => Promise<any> };
const callTool = (tool: unknown, input: object, lapIds: readonly number[], abortSignal?: AbortSignal) =>
  (tool as ToolRun).execute(input as never, { requestContext: bindLapScope(undefined, lapIds), abortSignal } as never);

const decodeBody = (result: Awaited<ReturnType<typeof alignedLapSetJob.run>>) => (result.ok ? new TextDecoder().decode(result.body) : result);

for (const [gameId, name] of [["f1-2025", "f1-2025-2026-04-22T11-42-43-029Z"], ["fm-2023", "fm-2023-with-pitting"]] as const) {
  describe(gameId, () => {
    let lapIds: number[];
    beforeAll(async () => {
      lapIds = await record(gameId, name, 3);
      for (const lapId of lapIds) expect(await getLapSliceSource(lapId)).not.toBeNull();
    }, 240_000);

    test("a zoomed comparison is byte-identical with, without and with partly missing slices", async () => {
      const overview: AlignedLapSetInput = { ids: lapIds, step: 1, start: undefined, end: undefined, processing: [], trackLengthMeters: null } as never;
      const built = await alignedLapSetJob.run(overview);
      if (!built.ok || !built.alignmentIndex) throw new Error("overview failed");
      const { alignmentIndex } = built;
      const span = alignmentIndex.nominalSpanMeters;
      let zoomedLaps = 0;
      for (const [start, end] of [[0, 120], [span * 0.4, span * 0.4 + 300], [span - 90, span], [span * 0.71, span * 0.71 + 1]]) {
        const zoom = { ...overview, step: 0.1, start, end, alignmentIndex } as AlignedLapSetInput;
        _telemetryCacheForTest.clear();
        const sliced = decodeBody(await alignedLapSetJob.run(zoom));
        zoomedLaps += lapIds.filter((lapId) => cacheGet(lapId) === undefined).length;
        const whole = await withoutSlices(lapIds, async () => decodeBody(await alignedLapSetJob.run(zoom)));
        const mixed = await withoutSlices([lapIds[0]!], async () => decodeBody(await alignedLapSetJob.run(zoom)));
        expect(typeof whole).toBe("string");
        expect(sliced === whole).toBe(true);
        expect(mixed === whole).toBe(true);
      }
      expect(zoomedLaps).toBeGreaterThan(0);
      const outside = { ...overview, step: 0.1, start: span + 10, end: span + 20, alignmentIndex } as AlignedLapSetInput;
      expect(await alignedLapSetJob.run(outside)).toEqual({ ok: false, status: 400, error: "Detail range is outside aligned lap span" });
    }, 240_000);

    test("lap windows are the same with and without slices, page by page", async () => {
      const [lapId, other] = lapIds as [number, number];
      const lap = (await getLapById(lapId))!;
      const packetCount = lap.telemetry.length;
      const lapMetres = lap.telemetry.at(-1)!.DistanceTraveled - lap.telemetry[0]!.DistanceTraveled;
      const channels = ["motion.speed", "inputs.brake"];
      const requests: object[] = [
        { range: { start: 0.3, end: 0.36 } },
        { range: { start: 0.97, end: 0.02 } },
        { range: { start: 0.5, end: 0.5 } },
        { metres: { start: 0, end: 60 } },
        { metres: { start: 500, end: 640 } },
        { metres: { start: lapMetres + 100, end: lapMetres + 200 } },
        { packet: 7 },
        { packet: packetCount },
        { range: { start: 0.1, end: 0.12 }, fromPacket: Math.floor(packetCount / 2) },
        { range: { start: 0.1, end: 0.12 }, fromPacket: packetCount + 5 },
        { metres: { start: 0, end: 60 }, fromPacket: packetCount - 1 },
        { range: { start: 0.3, end: 0.31 }, referenceLapId: other },
        { metres: { start: 100, end: 130 }, referenceLapId: other },
      ];
      const readAll = async () => {
        const pages: unknown[] = [];
        for (const request of requests) {
          let fromPacket: number | null = (request as { fromPacket?: number }).fromPacket ?? 0;
          while (fromPacket !== null) {
            const page: any = await callTool(lapEvidenceTools.get_lap_window, { lapId, channels, ...request, fromPacket }, lapIds).catch((error: Error) => ({ error: error.message, nextPacket: null }));
            pages.push(page);
            fromPacket = "referenceLapId" in request ? null : page.nextPacket;
          }
        }
        return pages;
      };
      _telemetryCacheForTest.clear();
      const sliced = await readAll();
      expect(sliced).toEqual(await withoutSlices(lapIds, readAll));
      expect(sliced.length).toBeGreaterThan(requests.length);
      expect(sliced.filter((page) => (page as { available?: boolean }).available).length).toBeGreaterThan(5);
    }, 240_000);

    test("the corner tool matches whole-lap definitions, with and without slices", async () => {
      for (const [corner, segment] of [["premiere", segments[0]!], [5, segments[2]!]] as const) {
        _telemetryCacheForTest.clear();
        const result = await callTool(compareCorner, { corner, lapIds }, lapIds);
        expect(await withoutSlices(lapIds, () => callTool(compareCorner, { corner, lapIds }, lapIds))).toEqual(result);
        expect(result.available).toBe(true);
        expect(result.rows.length).toBeGreaterThan(0);
        for (const [lapId, lapNumber, seconds, entrySpeed, minSpeed, exitSpeed, brakingPointM] of result.rows) {
          const lap = (await getLapById(lapId))!;
          const origin = lap.telemetry[0]!.DistanceTraveled, lapMetres = lap.telemetry.at(-1)!.DistanceTraveled - origin;
          const start = segment.startFrac * lapMetres;
          let approach = 300;
          let readStart = start - 330;
          while (readStart > 0) {
            const first = lap.telemetry.findLast((packet) => packet.DistanceTraveled < origin + readStart);
            if (!first || first.Brake <= BRAKE_ONSET_THRESHOLD) break;
            approach *= 2;
            readStart = start - approach;
          }
          const [metrics] = computeCornerMetrics(lap.telemetry, [{ index: 0, label: "", distanceStart: start, distanceEnd: segment.endFrac * lapMetres }], result.speedUnit, origin, undefined, approach);
          expect(lapNumber).toBe(lap.lapNumber);
          expect(seconds).toBe(cornerPassage(lap.telemetry, segment as never, lapClockSeconds(lap.telemetry))?.seconds ?? null);
          for (const [actual, expected] of [[entrySpeed, metrics!.entrySpeed], [minSpeed, metrics!.minSpeed], [exitSpeed, metrics!.exitSpeed]]) expect(actual).toBeCloseTo(expected, 0.9);
          if (metrics!.brakeOnsetDistanceM == null) expect(brakingPointM).toBeNull();
          else {
            expect(brakingPointM).not.toBeNull();
            expect(brakingPointM!).toBeCloseTo(metrics!.brakeOnsetDistanceM, 0.9);
          }
        }
      }
    }, 240_000);
  });
}

describe("many laps", () => {
  const range = { axis: "distance", start: 0.2, end: 0.25 } as const;
  const sessionLaps = () => captures[0]!.laps.map(({ lapId }) => lapId);

  test("results come back in request order and one failing lap does not affect the others", async () => {
    installProbePool();
    const [first, second, third] = sessionLaps() as [number, number, number];
    const expected = new Map<number, number[]>();
    for (const lapId of [first, second, third]) expected.set(lapId, (await readLapRange(lapId, range))!.packets.map(({ Speed }) => Speed));
    const missing = 987_654_321;
    const outcomes = await runLapRangeJob(speedProbeJob, { lapIds: [third, missing, first, second], range, params: { failsOnLap: first } });
    expect(outcomes.map(({ lapId }) => lapId)).toEqual([third, missing, first, second]);
    expect(outcomes[1]).toEqual({ lapId: missing, available: false, code: "not-found", reason: "Lap not found" });
    expect(outcomes[2]).toEqual({ lapId: first, available: false, code: "failed", reason: "probe refused this lap" });
    for (const index of [0, 3]) {
      const outcome = outcomes[index]!;
      if (!outcome.available) throw new Error(outcome.reason);
      expect([...outcome.value]).toEqual(expected.get(outcome.lapId)!);
    }
    expect(await runLapRangeJob(speedProbeJob, { lapIds: [], range, params: {} })).toEqual([]);
  }, 120_000);

  test("a lap that kills its worker is unavailable and its chunk is read again without it", async () => {
    installProbePool();
    const [first, second, third] = sessionLaps() as [number, number, number];
    const lapIds = Array.from({ length: 26 }, (_, index) => (index === 1 ? third : index % 2 ? first : second));
    const outcomes = await runLapRangeJob(speedProbeJob, { lapIds, range, params: { killsWorkerOnLap: third } });
    expect(outcomes.map(({ lapId }) => lapId)).toEqual(lapIds);
    expect(outcomes.map(({ available }) => available)).toEqual(lapIds.map((lapId) => lapId !== third));
  }, 120_000);

  test("aborting rejects as cancelled and leaves the pool usable", async () => {
    installProbePool();
    const lapIds = Array.from({ length: 60 }, (_, index) => sessionLaps()[index % 3]!);
    const abort = new AbortController();
    const running = runLapRangeJob(speedProbeJob, { lapIds, range, params: {}, signal: abort.signal });
    abort.abort();
    await expect(running).rejects.toMatchObject({ reason: "cancelled" });
    await expect(callTool(compareCorner, { corner: 4, lapIds: sessionLaps() }, sessionLaps(), abort.signal)).rejects.toMatchObject({ reason: "cancelled" });
    expect(await runLapRangeJob(speedProbeJob, { lapIds: sessionLaps(), range, params: {} })).toHaveLength(3);
  }, 120_000);

  test("on a pool worker the laps are read there instead of waiting for the pool", async () => {
    installProbePool();
    const lapIds = sessionLaps();
    const outcomes = await runWorkerJob(nestedProbe, { lapIds, range, params: { failsOnLap: lapIds[1] } });
    expect(outcomes.map(({ available }) => available)).toEqual([true, false, true]);
  }, 120_000);

  test("the corner tool names what it cannot answer", async () => {
    const lapIds = sessionLaps();
    await expect(callTool(compareCorner, { corner: 4, lapIds }, lapIds.slice(1))).rejects.toThrow();
    expect(await callTool(compareCorner, { corner: "Nowhere", lapIds }, lapIds)).toEqual({ available: false, reason: "Corner not found", corners: expect.any(Array) });
    const otherGame = captures[1]!.laps[0]!.lapId;
    const result = await callTool(compareCorner, { corner: 4, lapIds: [...lapIds, otherGame] }, [...lapIds, otherGame]);
    expect(result.unavailable).toContainEqual({ reason: "Lap is from another game or track", lapIds: [otherGame] });
  }, 120_000);
});
