import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rename } from "node:fs/promises";
import { getLapSliceIndex, saveLapSliceIndex } from "@raceiq/backend-core/db/lap-slice-index-queries";
import { _telemetryCacheForTest, cacheDelete } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { runUserCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
import { decodeLapSliceIndex, encodeLapSliceIndex } from "@raceiq/backend-core/session-capture/lap-slice-index";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import {
  decodeReplayPart, decodeSemanticLapTelemetry, REPLAY_PART_MEDIA_TYPE, SEMANTIC_REPLAY_MEDIA_TYPE,
  type ReplayPart, type ReplayPartsResponse, type ReplaySummaryResponse, type SemanticLapTelemetry,
} from "@raceiq/lap-replay-contracts";
import { lapWorkerJobs } from "@raceiq/lap-replay/server/lap-worker-jobs";
import { prepareSpectateLap } from "@raceiq/lap-replay/test-support/spectate-replay";
import type { GameId } from "@raceiq/shared/games/ids";
import { installWorkerPool, runWorkerJobsInline } from "@raceiq/worker-pool/client";
import type { WorkerPool } from "@raceiq/worker-pool/pool";
import { initServerGameAdapters } from "../../../src/games/init";
import { lapRoutes } from "../../../src/routes/laps/index";
import { createBackendWorkerPool } from "../../../src/worker-pool/create";
import { gt7Frames, iracingFramesFromIbt } from "../../support/session-capture/generated-frames";
import { registerGt7TestGame, whileGt7Runs } from "../../support/session-capture/gt7-test-game";
import { dropSliceIndex } from "../../support/session-capture/lap-parity";
import { recordCapture, recordingFrames, type CaptureFrame, type RecordedCapture } from "../../support/session-capture/record-capture";

const SESSIONS = "packages/test-fixtures/artifacts/sessions";
const SETUP_MS = 90_000;

let pool: WorkerPool;
beforeAll(() => {
  initGameAdapters(true);
  initServerGameAdapters();
  registerGt7TestGame();
  pool = createBackendWorkerPool({ size: 2 });
  installWorkerPool(pool);
});
afterAll(async () => {
  runWorkerJobsInline(null);
  installWorkerPool(null);
  await pool.close();
});

const get = (gameId: GameId, path: string, accept = "*/*") => lapRoutes.request(`/api/laps/${path}`, { headers: { "X-Game-Id": gameId, Accept: accept } });

async function readJson<T>(response: Response | Promise<Response>): Promise<T> {
  const answered = await response;
  if (answered.status !== 200) throw new Error(`${answered.status}: ${await answered.text()}`);
  return await answered.json() as T;
}

const readList = (gameId: GameId, lapId: number) => readJson<ReplayPartsResponse>(get(gameId, `${lapId}/replay-parts`));

async function readPart(gameId: GameId, lapId: number, revision: string, index: number): Promise<ReplayPart> {
  const response = await get(gameId, `${lapId}/replay-parts/${index}?revision=${revision}`);
  if (response.status !== 200) throw new Error(`Part ${index} of lap ${lapId}: ${response.status} ${await response.text()}`);
  expect(response.headers.get("Content-Type")).toBe(REPLAY_PART_MEDIA_TYPE);
  return decodeReplayPart(await response.arrayBuffer());
}

/** Out of order, as the page asks for them after a click on the timeline. */
async function readParts(gameId: GameId, lapId: number, list: ReplayPartsResponse): Promise<ReplayPart[]> {
  const parts: ReplayPart[] = [];
  for (const index of list.parts.map((_, part) => part).reverse()) parts[index] = await readPart(gameId, lapId, list.revision, index);
  return parts;
}

async function readWholeReplay(gameId: GameId, lapId: number): Promise<SemanticLapTelemetry> {
  const response = await get(gameId, `${lapId}/semantic-telemetry`, SEMANTIC_REPLAY_MEDIA_TYPE);
  if (response.status !== 200) throw new Error(await response.text());
  return decodeSemanticLapTelemetry(await response.json());
}

/** JSON turned the -0 of the whole replay into 0; the binary parts keep it. */
function withoutNegativeZero(value: unknown): unknown {
  if (value === 0) return 0;
  if (Array.isArray(value)) return value.map(withoutNegativeZero);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withoutNegativeZero(entry)]));
  return value;
}

function expectSame(actual: unknown, expected: unknown, where: () => string): void {
  if (actual === expected || Object.is(actual, expected) || Bun.deepEquals(withoutNegativeZero(actual), withoutNegativeZero(expected), true)) return;
  throw new Error(`${where()}: ${JSON.stringify(actual)} instead of ${JSON.stringify(expected)}`);
}

/** Opponents have their own recording; the player's parts leave their channels out and nothing else. */
const isOpponentChannel = (semanticId: string) => semanticId.includes(".competitor.") || semanticId === "identity.player-car-index";

function expectSameFrames(parts: readonly ReplayPart[], list: ReplayPartsResponse, whole: SemanticLapTelemetry): void {
  const omitted = whole.requestedSemanticIds.filter((semanticId) => !list.requestedSemanticIds.includes(semanticId));
  expect(omitted).toEqual(whole.envelopes[0]!.simulator === "lmu" ? whole.requestedSemanticIds.filter(isOpponentChannel) : []);
  expect(list.requestedSemanticIds.every((semanticId) => whole.requestedSemanticIds.includes(semanticId))).toBe(true);
  expect(list.frameCount).toBe(whole.envelopes.length);
  let next = 0;
  for (const [index, part] of parts.entries()) {
    expect({ firstFrame: part.firstFrame, frameCount: part.frameCount }).toEqual({ firstFrame: next, frameCount: list.parts[index]!.frameCount });
    expect(list.parts[index]!.firstFrame).toBe(next);
    expect([...part.channels.keys()].sort()).toEqual([...list.requestedSemanticIds].sort());
    for (let frame = 0; frame < part.frameCount; frame++) {
      const expected = whole.envelopes[next + frame]!;
      const at = (what: string) => () => `part ${index}, frame ${next + frame}, ${what}`;
      expectSame(part.sequence[frame], expected.sequence, at("sequence"));
      expectSame(part.observedAt[frame], expected.observedAt.milliseconds, at("observed time"));
      expectSame(part.receivedAt[frame], expected.receivedAt.milliseconds, at("received time"));
      expectSame(part.lmuAt(frame), expected.lmu, at("LMU context"));
      for (const { semanticId, value, state, freshness, unit } of expected.values) {
        if (omitted.includes(semanticId)) continue;
        const channel = part.channels.get(semanticId)!;
        expectSame(channel.valueAt(frame), value, at(semanticId));
        const quality = channel.qualityAt(frame);
        expectSame([quality.state, quality.freshness, channel.unit], [state, freshness, unit], at(`${semanticId} quality`));
      }
    }
    next += part.frameCount;
  }
  expect(next).toBe(list.frameCount);
}

function joinSamples(parts: readonly ReplayPart[]) {
  const frame: number[] = [], time: number[] = [], distance: number[] = [], run: number[] = [], motion: number[] = [];
  let nextRun = 0;
  for (const { firstFrame, samples } of parts) {
    const offset = nextRun - (samples.continuesRun ? 1 : 0);
    for (let sample = 0; sample < samples.time.length; sample++) {
      frame.push(firstFrame + samples.frame[sample]!);
      time.push(samples.time[sample]!);
      distance.push(samples.distance[sample]!);
      run.push(offset + samples.run[sample]!);
      motion.push(samples.motion[sample]!);
    }
    nextRun = run.at(-1)! + 1;
  }
  return { frame, time, distance, run, motion };
}

function expectSameSamples(parts: readonly ReplayPart[], list: ReplayPartsResponse, whole: SemanticLapTelemetry): void {
  const expected = prepareSpectateLap(whole);
  const joined = joinSamples(parts);
  expect(joined.time.length).toBe(expected.samples.length);
  const moving = expected.motionSamples && new Set(expected.motionSamples);
  let run = -1;
  let previousFrame = -1;
  let firstReading = 0;
  for (const [index, sample] of expected.samples.entries()) {
    if (index === 0 || sample.run !== expected.samples[index - 1]!.run) run++;
    const at = (what: string) => () => `sample ${index}, ${what}`;
    const frame = (sample as unknown as { frame: { sequence: number } }).frame.sequence;
    expectSame(joined.time[index], sample.time, at("time"));
    expectSame(joined.distance[index], sample.distance, at("distance"));
    expectSame(joined.run[index], run, at("run"));
    expectSame(joined.frame[index], frame, at("frame"));
    expectSame(joined.motion[index], !moving || moving.has(sample) ? 1 : 0, at("motion"));
    if (frame !== previousFrame) firstReading = previousFrame + 1;
    expectSame(frame + 1 - firstReading, sample.inputTicks?.length ?? 1, at("readings"));
    previousFrame = frame;
  }
  expect(list.maximumGapSeconds ?? undefined).toBe(expected.maximumGapSeconds);
  expect(list.parts[0]!.startSeconds).toBe(expected.samples[0]!.time);
  expect(list.parts.at(-1)!.endSeconds).toBe(expected.duration);
  for (const [index, { samples }] of parts.entries()) {
    expect(samples.time[0]).toBe(list.parts[index]!.startSeconds);
    if (index > 0) expect(list.parts[index - 1]!.endSeconds).toBe(list.parts[index]!.startSeconds);
  }
}

async function expectSameReplay(gameId: GameId, lapId: number): Promise<{ list: ReplayPartsResponse; parts: ReplayPart[] }> {
  const list = await readList(gameId, lapId);
  const parts = await readParts(gameId, lapId, list);
  expect((await readList(gameId, lapId)).revision).toBe(list.revision);
  const whole = await readWholeReplay(gameId, lapId);
  expectSameFrames(parts, list, whole);
  expectSameSamples(parts, list, whole);
  expect({ sectorTimes: list.sectorTimes, sectorStarts: list.sectorStarts }).toEqual({ sectorTimes: whole.sectorTimes, sectorStarts: whole.sectorStarts });
  const summary = await readJson<ReplaySummaryResponse>(get(gameId, `${lapId}/replay-summary?revision=${list.revision}`));
  expect(summary).toEqual({ insights: whole.insights, detectorCoverage: whole.detectorCoverage, suspensionStops: whole.suspensionStops });
  return { list, parts };
}

interface ReplayCase {
  readonly game: GameId;
  readonly recording: string;
  readonly frames?: () => AsyncIterable<CaptureFrame> | Iterable<CaptureFrame>;
  readonly lapLimit: number;
  /** Parts of every recorded lap. */
  readonly parts: readonly number[];
  /** Channel that some part after the first has to report as stale, because its value was last new in an earlier part. */
  readonly staleChannel?: string;
  readonly recordLmuOpponents?: true;
}

/** This recording is older than the recorder clock; today's recorder stamps every AMS2 frame. */
async function* withRecorderClock(frames: AsyncIterable<CaptureFrame>, intervalMs: number): AsyncGenerator<CaptureFrame> {
  let frameTimeMs = 1_790_000_000_000;
  let count = 0;
  for await (const { frame } of frames) {
    yield { frame, frameTimeMs };
    frameTimeMs += intervalMs + (count++ % 3);
  }
}

const CASES: readonly ReplayCase[] = [
  { game: "f1-2025", recording: "f1-2025-2026-04-22T11-42-43-029Z/fixture.json", lapLimit: 2, parts: [8, 8] },
  // The first lap has three frames.
  { game: "fm-2023", recording: "fm-2023-2026-04-09T21-55-03-186Z/fixture.json", lapLimit: 3, parts: [1, 8, 8] },
  // The clock of the first lap goes back more than a second.
  { game: "fm-2023", recording: "fm-2023-with-pitting/fixture.json", lapLimit: 3, parts: [1, 7, 9] },
  // The last lap was left after four seconds.
  { game: "acc", recording: "acc-2026-04-23T16-42-16-158Z/fixture.json", lapLimit: 3, parts: [6, 8, 8, 1] },
  { game: "ac-evo", recording: "ac-evo-eifel-restart-2026-12-12/fixture.json", lapLimit: 2, parts: [2, 8] },
  // The recorder clock of these laps is repaired from the whole lap.
  { game: "ac-evo", recording: "session-ac-evo-mid-2026-04-21T20-24-34-810Z/fixture.json", lapLimit: 2, parts: [8, 1, 1] },
  {
    game: "ams2", recording: "ams2-race-pit-stop with recorder clock", lapLimit: 2, parts: [6, 5, 2],
    frames: () => withRecorderClock(recordingFrames("ams2", `${SESSIONS}/ams2-race-pit-stop/fixture.json`), 109),
  },
  {
    game: "ams2", recording: "ams2-invalid-finish-pit-timer-clear with recorder clock", lapLimit: 2, parts: [8, 8],
    frames: () => withRecorderClock(recordingFrames("ams2", `${SESSIONS}/ams2-invalid-finish-pit-timer-clear/fixture.json`), 10),
  },
  // Without a recorder clock the longest bridged silence needs every packet.
  { game: "ams2", recording: "ams2-qualifying.bin.gz", lapLimit: 3, parts: [1, 1, 1, 1] },
  { game: "lmu", recording: "lmu-2026-10-22T21-59-41-929Z/fixture.json", lapLimit: 1, parts: [8] },
  { game: "lmu", recording: "lmu-2026-09-22T21-18-23-218Z/fixture.json", lapLimit: 2, parts: [7, 7] },
  // Short stretches of three laps, recorded with the whole field.
  {
    game: "lmu", recording: "lmu-real-opponents-2026-10-22", lapLimit: 1, parts: [1, 2, 1], recordLmuOpponents: true,
    frames: () => recordingFrames("lmu", "packages/game-lmu/test/fixtures/sessions/lmu-real-opponents-2026-10-22.bin.gz"),
  },
  { game: "iracing", recording: "iracing-daytona-am-vantage-gt3-pit.bin.gz", lapLimit: 3, parts: [9, 5, 8, 2], staleChannel: "tires.tire-wear" },
  // Both laps have about sixty frames, too few to cut.
  { game: "iracing", recording: "iracing-road-america-gt3/fixture.json", lapLimit: 2, parts: [1, 1] },
  {
    game: "iracing", recording: "iracing-navarra-mx5-2026-10-19.ibt", lapLimit: 1, parts: [8], staleChannel: "tires.tire-wear",
    frames: () => iracingFramesFromIbt(`${SESSIONS}/iracing-navarra-mx5-2026-10-19.ibt`),
  },
];

const record = async (game: GameId, frames: AsyncIterable<CaptureFrame> | Iterable<CaptureFrame>, lapLimit: number, recordLmuOpponents = false) => {
  const capture = await recordCapture(game, frames, { lapLimit, recordLmuOpponents });
  await runUserCompressionNow();
  return capture;
};

describe.each(CASES.map((item) => [`${item.game} ${item.recording}`, item] as const))("%s", (_name, item) => {
  let capture: RecordedCapture;
  beforeAll(async () => {
    capture = await record(item.game, item.frames?.() ?? recordingFrames(item.game, `${SESSIONS}/${item.recording}`), item.lapLimit, item.recordLmuOpponents);
  }, SETUP_MS);
  afterAll(async () => { await capture?.dispose(); });

  test("parts joined together equal the whole lap", async () => {
    const counts: number[] = [];
    let staleParts = 0;
    for (const { lapId } of capture.laps) {
      const { list, parts } = await expectSameReplay(item.game, lapId);
      counts.push(parts.length);
      for (const { channels, frameCount } of parts.slice(1)) if (item.staleChannel && channels.get(item.staleChannel)!.qualityAt(frameCount - 1).freshness === "stale") staleParts++;
      expect(list.parts.every(({ frameCount }) => frameCount > 0)).toBe(true);
    }
    expect(counts).toEqual([...item.parts]);
    if (item.staleChannel) expect(staleParts).toBeGreaterThan(0);
  }, 90_000);

  if (item.parts.some((count) => count > 1)) {
    test("P3 no part needs the whole lap", async () => {
      const position = item.parts.findIndex((count) => count > 1);
      const { lapId } = capture.laps[position]!;
      runWorkerJobsInline(lapWorkerJobs);
      _telemetryCacheForTest.clear();
      try {
        const list = await readList(item.game, lapId);
        await readParts(item.game, lapId, list);
        expect(_telemetryCacheForTest.get(lapId)).toBeUndefined();
        await readJson(get(item.game, `${lapId}/replay-summary?revision=${list.revision}`));
        expect(_telemetryCacheForTest.get(lapId)).toBeDefined();
      } finally {
        runWorkerJobsInline(null);
        _telemetryCacheForTest.clear();
      }
    }, 60_000);
  }
});

// Runs before the next Forza recording: after one, the packet detection takes GT7 packets for Forza packets.
test("gt7 laps are never sliced and come as one part", async () => {
  await whileGt7Runs(async () => {
    const capture = await record("gt7", gt7Frames({ laps: 2, framesPerLap: 3_600 }), 2);
    // Only this thread knows the GT7 stand-in.
    runWorkerJobsInline(lapWorkerJobs);
    try {
      const { lapId } = capture.laps[0]!;
      const list = await readList("gt7", lapId);
      expect(list.parts).toHaveLength(1);
      const part = await readPart("gt7", lapId, list.revision, 0);
      expect({ frames: part.frameCount, end: part.samples.time.at(-1) }).toEqual({ frames: list.frameCount, end: list.parts[0]!.endSeconds });
    } finally {
      runWorkerJobsInline(null);
      await capture.dispose();
    }
  });
}, SETUP_MS);

describe("laps that cannot be read in parts", () => {
  let capture: RecordedCapture;
  beforeAll(async () => {
    capture = await record("fm-2023", recordingFrames("fm-2023", `${SESSIONS}/fm-2023-with-pitting/fixture.json`), 3);
  }, SETUP_MS);
  afterAll(async () => { await capture?.dispose(); });
  const lapIdAt = (position: number) => capture.laps[position]!.lapId;

  test("E1 a lap without an index comes as one part, and a new index changes the revision", async () => {
    const lapId = lapIdAt(1);
    const row = await dropSliceIndex(lapId);
    const { list: whole } = await expectSameReplay("fm-2023", lapId);
    expect(whole.parts).toHaveLength(1);
    await saveLapSliceIndex(lapId, row!, row!.payload, row!.failure);
    const list = await readList("fm-2023", lapId);
    expect(list.parts.length).toBeGreaterThan(1);
    expect(list.revision).not.toBe(whole.revision);
    for (const path of ["replay-parts/0", "replay-summary"]) {
      const stale = await get("fm-2023", `${lapId}/${path}?revision=${whole.revision}`);
      expect({ status: stale.status, body: await stale.json() }).toMatchObject({ status: 409, body: { code: "REPLAY_CHANGED" } });
    }
  }, 60_000);

  test("E1 a damaged index gives one part", async () => {
    const lapId = lapIdAt(2);
    const row = await getLapSliceIndex(lapId);
    const damaged = Buffer.from(row!.payload!);
    damaged[damaged.length >> 1]! ^= 0xff;
    await saveLapSliceIndex(lapId, row!, damaged, null);
    expect((await expectSameReplay("fm-2023", lapId)).parts).toHaveLength(1);
  }, 60_000);

  test("a part that does not fit its neighbours makes the lap load whole", async () => {
    const lapId = lapIdAt(0);
    const row = await getLapSliceIndex(lapId);
    const index = decodeLapSliceIndex(row!.payload!);
    expect(index.facts.largestClockRollback).toBeGreaterThan(1);
    await saveLapSliceIndex(lapId, row!, encodeLapSliceIndex({ ...index, facts: { ...index.facts, largestClockRollback: 0 } }), null);
    cacheDelete(lapId);
    const list = await readList("fm-2023", lapId);
    expect(list.parts.length).toBeGreaterThan(1);
    const refused = await get("fm-2023", `${lapId}/replay-parts/0?revision=${list.revision}`);
    expect({ status: refused.status, body: await refused.json() }).toMatchObject({ status: 409, body: { code: "REPLAY_CHANGED" } });
    const { list: whole } = await expectSameReplay("fm-2023", lapId);
    expect(whole.parts).toHaveLength(1);
    expect(whole.revision).not.toBe(list.revision);
  }, 60_000);

  test("requests that cannot be answered say why", async () => {
    const lapId = lapIdAt(1);
    const { revision, parts } = await readList("fm-2023", lapId);
    const status = async (gameId: GameId, path: string) => (await get(gameId, path)).status;
    expect(await status("acc", `${lapId}/replay-parts`)).toBe(404);
    expect(await status("fm-2023", "999999999/replay-parts")).toBe(404);
    expect(await status("fm-2023", `${lapId}/replay-parts/${parts.length}?revision=${revision}`)).toBe(404);
    expect(await status("fm-2023", `${lapId}/replay-parts/x?revision=${revision}`)).toBe(400);
    expect(await status("fm-2023", `${lapId}/replay-parts/0`)).toBe(400);
    expect((await lapRoutes.request(`/api/laps/${lapId}/replay-parts`)).status).toBe(400);
  });

  test("a recording that cannot be read is reported with its reason", async () => {
    const { lapId, path } = capture.laps[1]!;
    const { revision } = await readList("fm-2023", lapId);
    await rename(path, `${path}.away`);
    try {
      cacheDelete(lapId);
      const answers = await Promise.all([get("fm-2023", `${lapId}/replay-parts`), get("fm-2023", `${lapId}/replay-parts/0?revision=${revision}`)]);
      for (const answer of answers) {
        expect(answer.status).toBe(422);
        expect(await answer.json()).toMatchObject({ error: expect.any(String) });
      }
    } finally {
      await rename(`${path}.away`, path);
    }
  }, 60_000);

  test("P6 a cancelled request is not worked on", async () => {
    const lapId = lapIdAt(1);
    const { revision } = await readList("fm-2023", lapId);
    const response = await lapRoutes.request(`/api/laps/${lapId}/replay-parts/0?revision=${revision}`, { headers: { "X-Game-Id": "fm-2023" }, signal: AbortSignal.abort() });
    expect(response.status).toBe(408);
  });
});
