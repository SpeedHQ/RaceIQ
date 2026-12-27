import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { readLapRange } from "@raceiq/backend-core/db/lap-range-queries";
import { deleteLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { getLapSliceIndex, saveLapSliceIndex } from "@raceiq/backend-core/db/lap-slice-index-queries";
import * as lapSlices from "@raceiq/backend-core/db/lap-slices";
import type { LapSliceSource } from "@raceiq/backend-core/db/lap-slices";
import { cacheDelete, sliceCacheGet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { runUserCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
import { reprocessSession } from "@raceiq/backend-core/session-capture/reprocess";
import { iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { encodeGzipMember, locateGzipMembers } from "@raceiq/capture-formats/session/sliced-gzip";
import { readStoredFile } from "@raceiq/capture-formats/session/stored-file";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { installWorkerPool } from "@raceiq/worker-pool/client";
import type { WorkerPool } from "@raceiq/worker-pool/pool";
import { initServerGameAdapters } from "../../../src/games/init";
import { lapRoutes } from "../../../src/routes/laps/index";
import { createBackendWorkerPool } from "../../../src/worker-pool/create";
import { gt7Frames, iracingFramesFromIbt } from "../../support/session-capture/generated-frames";
import { registerGt7TestGame, whileGt7Runs } from "../../support/session-capture/gt7-test-game";
import {
  availableAxes, bounds, dropSliceIndex, expectEverySlice, expectRange, expectRanges, expectSamePackets, LMU_OPPONENT_FIELDS, loadWholeLap,
  readRange, readWindowPages, requireSlices, seededRandom, slicesWrongWithoutState, wholeLapPositions, withoutOpponents, type WholeLap,
} from "../../support/session-capture/lap-parity";
import { recordCapture, recordingFrames, type CaptureFrame, type RecordedCapture, type RecordedLap } from "../../support/session-capture/record-capture";

const SESSIONS = "packages/test-fixtures/artifacts/sessions";
const SETUP_MS = 90_000;
const RANDOM_WINDOWS = 200;
const RANDOM_SEED = 20_261_225;
const MAX_FILE_GROWTH = 0.03;
const MAX_INDEX_SHARE = 0.02;

type SpecialCase = "delayed finish" | "running start" | "cleared timer" | "pit stop" | "segment context" | "opponents";

interface ParityCase {
  readonly game: GameId;
  readonly recording: string;
  readonly frames: () => AsyncIterable<CaptureFrame> | Iterable<CaptureFrame>;
  readonly lapLimit: number;
  /** Laps, by position, that must keep loading whole, with the recorded reason. */
  readonly wholeLaps?: Readonly<Record<number, string>>;
  /** Slices of this game decode wrongly without their saved parser state. */
  readonly needsState?: true;
  readonly nativeFraction?: true;
  /** Lap, by position, that has to stay inside the size limits. */
  readonly sizeLap?: number;
  readonly covers?: readonly SpecialCase[];
  /** Reprocessing this recording changes a lap window, which leaves every lap of a live-recorded session unreadable. */
  readonly reprocessLosesLaps?: true;
  /** Runs on the plain lap files before they are compressed. */
  readonly prepare?: (laps: readonly RecordedLap[]) => void;
}

const F1_PACKET_ID_OFFSET = 6;
const F1_FRAME_IDENTIFIER_OFFSET = 19;

/** Rewrites a lap in members that begin before each packet of a moment, once for every packet type the lap has. */
function cutInsideF1Moments({ path, chunk }: RecordedLap): void {
  const decoded = readFileSync(path);
  const cutByType = new Map<number, number>();
  let previousMoment = -1;
  let frameNumber = 0;
  for (const record of iterateSessionCaptureRecords(decoded, undefined, { strict: true })) {
    if (record.kind !== "frame") continue;
    const type = record.frame.readUInt8(F1_PACKET_ID_OFFSET);
    const moment = record.frame.readUInt32LE(F1_FRAME_IDENTIFIER_OFFSET);
    if (++frameNumber > chunk.ownedFrameCount! / 3 && moment === previousMoment && !cutByType.has(type)) cutByType.set(type, record.offset);
    previousMoment = moment;
  }
  expect(cutByType.size).toBeGreaterThanOrEqual(8);
  const offsets = [0, ...[...cutByType.values()].sort((a, b) => a - b)];
  writeFileSync(path, Buffer.concat(offsets.map((offset, slice) =>
    encodeGzipMember(decoded.subarray(offset, offsets[slice + 1] ?? decoded.length), slice === 0 ? decoded.length : undefined))));
}

const fixture = (game: GameId, name: string) => () => recordingFrames(game, `${SESSIONS}/${name}`);
const NO_RECORDER_CLOCK = "Lap timestamps need whole-lap repair";

const CASES: readonly ParityCase[] = [
  { game: "fm-2023", recording: "fm-2023-2026-04-09T21-55-03-186Z", frames: fixture("fm-2023", "fm-2023-2026-04-09T21-55-03-186Z/fixture.json"), lapLimit: 4, sizeLap: 2, covers: ["delayed finish", "running start"] },
  { game: "fm-2023", recording: "fm-2023-with-pitting", frames: fixture("fm-2023", "fm-2023-with-pitting/fixture.json"), lapLimit: 3, covers: ["pit stop"], reprocessLosesLaps: true },
  { game: "acc", recording: "acc-2026-04-23T16-42-16-158Z", frames: fixture("acc", "acc-2026-04-23T16-42-16-158Z/fixture.json"), lapLimit: 4, sizeLap: 0, covers: ["delayed finish"] },
  {
    game: "ac-evo", recording: "session-ac-evo-mid-2026-04-21T20-24-34-810Z", frames: fixture("ac-evo", "session-ac-evo-mid-2026-04-21T20-24-34-810Z/fixture.json"),
    lapLimit: 3, needsState: true, nativeFraction: true, wholeLaps: { 1: NO_RECORDER_CLOCK, 2: NO_RECORDER_CLOCK, 3: NO_RECORDER_CLOCK },
  },
  {
    game: "ac-evo", recording: "ac-evo-eifel-restart-2026-12-12", frames: fixture("ac-evo", "ac-evo-eifel-restart-2026-12-12/fixture.json"),
    lapLimit: 2, needsState: true, nativeFraction: true, sizeLap: 1, covers: ["segment context"],
  },
  {
    game: "f1-2025", recording: "f1-2025-2026-04-22T11-42-43-029Z", frames: fixture("f1-2025", "f1-2025-2026-04-22T11-42-43-029Z/fixture.json"),
    lapLimit: 2, needsState: true, nativeFraction: true, sizeLap: 0, covers: ["delayed finish", "segment context"], prepare: (laps) => cutInsideF1Moments(laps[1]!),
  },
  { game: "ams2", recording: "ams2-race-pit-stop", frames: fixture("ams2", "ams2-race-pit-stop/fixture.json"), lapLimit: 6, covers: ["pit stop", "cleared timer"], reprocessLosesLaps: true },
  { game: "ams2", recording: "ams2-invalid-finish-pit-timer-clear", frames: fixture("ams2", "ams2-invalid-finish-pit-timer-clear/fixture.json"), lapLimit: 4, sizeLap: 0, reprocessLosesLaps: true },
  { game: "ams2", recording: "ams2-qualifying", frames: fixture("ams2", "ams2-qualifying.bin.gz"), lapLimit: 5 },
  { game: "lmu", recording: "lmu-2026-10-22T21-59-41-929Z", frames: fixture("lmu", "lmu-2026-10-22T21-59-41-929Z/fixture.json"), lapLimit: 1, nativeFraction: true, sizeLap: 0 },
  { game: "lmu", recording: "lmu-2026-09-22T21-18-23-218Z", frames: fixture("lmu", "lmu-2026-09-22T21-18-23-218Z/fixture.json"), lapLimit: 2, nativeFraction: true, sizeLap: 1 },
  {
    game: "lmu", recording: "lmu-real-opponents-2026-10-22", lapLimit: 4, nativeFraction: true, covers: ["opponents"],
    frames: () => recordingFrames("lmu", "packages/game-lmu/test/fixtures/sessions/lmu-real-opponents-2026-10-22.bin.gz"),
  },
  // Recorded at 10 Hz: the saved states are as large as at 60 Hz but the file is six times smaller, so no size limit applies.
  { game: "iracing", recording: "iracing-daytona-am-vantage-gt3-pit", frames: fixture("iracing", "iracing-daytona-am-vantage-gt3-pit.bin.gz"), lapLimit: 4, needsState: true, nativeFraction: true, covers: ["pit stop"] },
  { game: "iracing", recording: "iracing-road-america-gt3", frames: fixture("iracing", "iracing-road-america-gt3/fixture.json"), lapLimit: 2, needsState: true, nativeFraction: true },
  { game: "iracing", recording: "iracing-navarra-mx5-2026-10-19", frames: () => iracingFramesFromIbt(`${SESSIONS}/iracing-navarra-mx5-2026-10-19.ibt`), lapLimit: 1, needsState: true, nativeFraction: true, sizeLap: 0 },
];

let pool: WorkerPool;
beforeAll(() => {
  initGameAdapters(true);
  initServerGameAdapters();
  registerGt7TestGame();
  pool = createBackendWorkerPool({ size: 2 });
  installWorkerPool(pool);
});
afterAll(async () => {
  installWorkerPool(null);
  await pool.close();
});

interface LoadedLap {
  readonly recorded: RecordedLap;
  readonly original: Buffer;
  /** Loaded from the plain file, before it was compressed. */
  readonly before: WholeLap;
  /** Packets a slice must return: the whole lap, without opponents for LMU. */
  readonly packets: readonly TelemetryPacket[];
}

async function loadLaps(capture: RecordedCapture): Promise<LoadedLap[]> {
  const loaded: LoadedLap[] = [];
  for (const recorded of capture.laps) {
    const before = await loadWholeLap(recorded.lapId);
    loaded.push({ recorded, original: readFileSync(recorded.path), before, packets: capture.gameId === "lmu" ? withoutOpponents(before.telemetry) : before.telemetry });
  }
  return loaded;
}

describe.each(CASES.map((item) => [`${item.game} ${item.recording}`, item] as const))("%s", (_name, item) => {
  let capture: RecordedCapture;
  let laps: LoadedLap[];
  let sliced: { lap: LoadedLap; source: LapSliceSource }[];

  beforeAll(async () => {
    capture = await recordCapture(item.game, item.frames(), { lapLimit: item.lapLimit, recordLmuOpponents: item.covers?.includes("opponents") ?? false });
    laps = await loadLaps(capture);
    item.prepare?.(capture.laps);
    await runUserCompressionNow();
    sliced = [];
    for (const [position, lap] of laps.entries()) if (!item.wholeLaps?.[position]) sliced.push({ lap, source: await requireSlices(lap.recorded.lapId) });
  }, SETUP_MS);
  afterAll(async () => { await capture?.dispose(); });

  test("S1 sliced files decompress to the original bytes", async () => {
    expect(laps.length).toBeGreaterThan(0);
    for (const { recorded: { path }, original } of laps) {
      const stored = readFileSync(path);
      expect(gunzipSync(stored).equals(original)).toBe(true);
      expect(Buffer.from(Bun.gunzipSync(stored)).equals(original)).toBe(true);
      const chunks: Uint8Array[] = [];
      for await (const chunk of readStoredFile(path)) chunks.push(chunk);
      expect(Bun.SHA256.hash(Buffer.concat(chunks), "hex")).toBe(Bun.SHA256.hash(original, "hex"));
    }
    for (const { lap, source } of sliced) expect(locateGzipMembers(readFileSync(lap.recorded.path))).toHaveLength(source.index.slices.length);
  });

  test("a whole lap has the same packets after slicing", async () => {
    for (const { recorded: { lapId }, before } of laps) {
      const after = await loadWholeLap(lapId);
      expect(after.telemetry.length).toBe(before.telemetry.length);
      expectSamePackets(after.telemetry, before.telemetry, 0, `lap ${lapId}`);
    }
  });

  test("S2 every slice equals its packets of the whole lap", async () => {
    for (const { lap, source } of sliced) await expectEverySlice(source, lap.packets);
  });

  test("S3 ranges equal the same packets of the whole lap", async () => {
    for (const { lap: { before, packets }, source } of sliced) await expectRanges(source, before, packets);
  }, 60_000);

  test(`S3 ${RANDOM_WINDOWS} random windows equal the same packets of the whole lap`, async () => {
    const random = seededRandom(RANDOM_SEED);
    const { lap: { before, packets, recorded: { lapId } }, source } = sliced.toSorted((a, b) => b.lap.packets.length - a.lap.packets.length)[0]!;
    const axes = availableAxes(source).map((axis) => ({ axis, positions: wholeLapPositions(before, axis) }));
    cacheDelete(lapId);
    for (let window = 0; window < RANDOM_WINDOWS; window++) {
      const { axis, positions } = axes[window % axes.length]!;
      const [low, high] = axis === "time" ? bounds(positions) : [0, 1];
      const span = high - low;
      const start = low + random() * span;
      const end = start + random() * 0.05 * span;
      await expectRange(lapId, packets, positions, { axis, start, end: axis !== "time" && end > 1 ? end - 1 : end });
    }
    cacheDelete(lapId);
  }, 60_000);

  test("S4 get-lap-window returns the same pages with and without an index", async () => {
    const { lap: { recorded: { lapId }, before } } = sliced.toSorted((a, b) => b.lap.packets.length - a.lap.packets.length)[0]!;
    const driven = before.telemetry.at(-1)!.DistanceTraveled - before.telemetry[0]!.DistanceTraveled;
    const selections = [
      ...[[0, 0.05], [0.48, 0.53], [0.97, 0.03]].map(([start, end]) => ({ range: { start: start!, end: end! } })),
      { metres: { start: 0, end: 50 } }, ...(Number.isFinite(driven) ? [{ metres: { start: Math.max(0, driven * 0.48), end: Math.max(1, driven * 0.53) } }] : []),
    ];
    const read = async () => {
      const pages = [];
      for (const selection of selections) {
        cacheDelete(lapId);
        pages.push(await readWindowPages(lapId, selection));
      }
      return pages;
    };
    const withIndex = await read();
    const row = await dropSliceIndex(lapId);
    const withoutIndex = await read();
    await saveLapSliceIndex(lapId, row!, row!.payload, row!.failure);
    expect(withIndex.some((pages) => pages.length > 1)).toBe(before.telemetry.length > 640);
    expect(withIndex).toStrictEqual(withoutIndex);
    await requireSlices(lapId);
  });

  test("S7 replay windows are the same with and without an index", async () => {
    for (const { lap: { recorded: { lapId }, before } } of sliced) {
      const seconds = Math.floor(before.lapTime);
      const windows = [
        ...[0, seconds * 0.5, seconds * 0.9].map((start) => ({ axis: "time", start, end: start + 5 })),
        ...[[0, 0.05], [0.48, 0.53], [0.95, 1]].map(([start, end]) => ({ axis: "position", start, end })),
      ];
      const read = async () => {
        const responses = [];
        for (const window of windows) {
          cacheDelete(lapId);
          const response = await lapRoutes.request("/api/laps/replay-window", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [lapId], ...window }),
          });
          expect(response.status).toBe(200);
          responses.push(await response.json());
        }
        return responses;
      };
      const withIndex = await read();
      const row = await dropSliceIndex(lapId);
      const withoutIndex = await read();
      await saveLapSliceIndex(lapId, row!, row!.payload, row!.failure);
      expect(withIndex).toStrictEqual(withoutIndex);
    }
  }, 240_000);

  test("S6 slices without their saved state are recognised as wrong", async () => {
    const wrong = [];
    for (const { lap, source } of sliced) {
      if (!item.needsState && item.game !== "ams2") expect(source.index.slices.every(({ parserState }) => parserState === null)).toBe(true);
      wrong.push(...await slicesWrongWithoutState(source, lap.packets));
    }
    const cut = sliced.some(({ source }) => source.index.slices.length > 1);
    if (item.needsState && cut) expect(wrong.length).toBeGreaterThan(0);
    else expect(wrong).toEqual([]);
  });

  test("S8 a repeated range decodes nothing", async () => {
    const { lap: { before, recorded: { lapId } }, source } = sliced[0]!;
    const start = wholeLapPositions(before, "time").find((position) => position !== null)!;
    cacheDelete(lapId);
    const decode = spyOn(lapSlices, "decodeLapSlices");
    try {
      const range = { axis: "time", start, end: start + 5 } as const;
      const first = await readRange(lapId, range);
      const decodes = decode.mock.calls.length;
      expect({ source: first.source, decodes }).toEqual({ source: "slices", decodes: 1 });
      expect(await readRange(lapId, range)).toStrictEqual(first);
      expect(decode.mock.calls.length).toBe(decodes);
      expect(sliceCacheGet(lapId, 0, source.publicationIdentity)).toBeDefined();
    } finally {
      decode.mockRestore();
    }
  });

  if (!item.nativeFraction) {
    test("E6 a lap without a native fraction returns the whole lap for one", async () => {
      const { lap: { recorded: { lapId }, packets } } = sliced[0]!;
      const result = await readRange(lapId, { axis: "fraction", start: 0.2, end: 0.3 });
      cacheDelete(lapId);
      expect(result).toMatchObject({ source: "whole-lap", axisAvailable: false, firstPacketIndex: 0, runs: [{ firstPacketIndex: 0, packetCount: packets.length }] });
      expectSamePackets(result.packets, packets, 0, `lap ${lapId}`);
    });
  }

  if (item.wholeLaps) {
    test("E9 laps that need timestamp repair load whole", async () => {
      for (const [position, failure] of Object.entries(item.wholeLaps!)) {
        const { recorded: { lapId }, before, packets } = laps[Number(position)]!;
        expect(await getLapSliceIndex(lapId)).toMatchObject({ payload: null });
        expect((await dropSliceIndex(lapId))?.failure).toBe(failure);
        await expectRange(lapId, packets, wholeLapPositions(before, "distance"), { axis: "distance", start: 0.4, end: 0.45 }, "whole-lap");
        cacheDelete(lapId);
      }
    });
  }

  if (item.covers?.includes("delayed finish")) {
    test("E8 the delayed finish belongs to the last slice", async () => {
      let finished = 0;
      for (const { lap, source } of sliced) {
        const last = source.index.slices.length - 1;
        const [decoded] = await lapSlices.decodeLapSlices(source, [last]);
        const { packetCount, skippedPackets } = source.index.slices[last]!;
        if (decoded!.packets.length - skippedPackets === packetCount) continue;
        expect(decoded!.trailing).not.toBeNull();
        expect(decoded!.packets.length - skippedPackets + 1).toBe(packetCount);
        expect(lapSlices.finishLapSlice(source.index, decoded!).at(-1)).toStrictEqual(lap.packets.at(-1)!);
        finished++;
      }
      expect(finished).toBeGreaterThan(0);
    });
  }

  if (item.covers?.includes("running start")) {
    test("E7 packets are numbered after the running start", async () => {
      const trimmed = sliced.filter(({ source }) => source.index.slices.some(({ skippedPackets }) => skippedPackets > 0));
      expect(trimmed.length).toBeGreaterThan(0);
      for (const { lap, source } of trimmed) {
        expect(source.index.slices[0]!.firstPacketIndex).toBe(0);
        cacheDelete(lap.recorded.lapId);
        const start = await readRange(lap.recorded.lapId, { axis: "time", start: 0, end: 1 });
        expect(start).toMatchObject({ source: "slices", firstPacketIndex: 0 });
        expect(start.packets[0]).toStrictEqual(lap.packets[0]!);
      }
    });
  }

  if (item.covers?.includes("cleared timer")) {
    test("E7 a cleared lap timer is not a running start", () => {
      const cleared = sliced.filter(({ lap }) => lap.packets[0]!.CurrentLap < 0);
      expect(cleared.length).toBeGreaterThan(0);
      for (const { source } of cleared) expect(source.index.slices.every(({ skippedPackets }) => skippedPackets === 0)).toBe(true);
    });
  }

  if (item.covers?.includes("pit stop")) {
    test("E3 a standstill stays in one slice", () => {
      const standstills = sliced.flatMap(({ lap, source }) => {
        const sliceOf = (packet: number) => source.index.slices.findLastIndex(({ firstPacketIndex }) => firstPacketIndex <= packet);
        const longest = longestStandstill(lap.packets);
        return longest.count > 20 ? [{ first: sliceOf(longest.first), last: sliceOf(longest.first + longest.count - 1) }] : [];
      });
      expect(standstills.length).toBeGreaterThan(0);
      for (const { first, last } of standstills) expect(last - first).toBeLessThanOrEqual(1);
    });
  }

  if (item.covers?.includes("segment context")) {
    test("E11 context before the lap stays in the first slice", () => {
      const withContext = sliced.filter(({ lap }) => [...iterateSessionCaptureRecords(lap.original, undefined, { strict: true })].some(({ kind }) => kind === "segment-context"));
      expect(withContext.length).toBeGreaterThan(0);
      for (const { lap, source } of withContext) {
        expect(source.index.slices[0]!.decodedOffset).toBe(0);
        expect(source.index.slices[0]!.decodedLength).toBeGreaterThan(lap.recorded.chunk.ownedFrameByteOffset!);
      }
    });
  }

  if (item.covers?.includes("opponents")) {
    test("opponents are complete after slicing and left out of ranges", async () => {
      for (const { lap: { recorded: { lapId }, before } } of sliced) {
        const whole = await loadWholeLap(lapId);
        expect(whole.telemetry.every(({ lmu, lmuContext }) => lmuContext!.competitors && LMU_OPPONENT_FIELDS.every((field) => lmu![field] !== undefined))).toBe(true);
        expectSamePackets(whole.telemetry, before.telemetry, 0, `lap ${lapId}`);
        const range = await readRange(lapId, { axis: "distance", start: 0, end: 1 });
        expect(range).toMatchObject({ source: "slices", opponentsOmitted: true });
        expect(range.packets.every(({ lmu, lmuContext }) => !lmuContext!.competitors && LMU_OPPONENT_FIELDS.every((field) => lmu![field] === undefined))).toBe(true);
      }
    });
  }

  if (item.game === "lmu") {
    test("E19 two laps read at once do not disturb each other", async () => {
      const readers = [...sliced, ...sliced].map(({ lap: { recorded: { lapId }, before, packets } }, reader) => {
        const start = (reader % 4) * 0.2;
        return expectRange(lapId, packets, wholeLapPositions(before, "distance"), { axis: "distance", start, end: start + 0.3 });
      });
      for (const { lap } of sliced) cacheDelete(lap.recorded.lapId);
      await Promise.all(readers);
      for (const { lap } of sliced) cacheDelete(lap.recorded.lapId);
    });
  }

  if (item.prepare) {
    test("E10 slices cut inside a moment of F1 packets have the same values", () => {
      const { source } = sliced[1]!;
      expect(source.index.slices.length).toBeGreaterThanOrEqual(9);
    });
  }

  test("AC9 file and index stay small", async () => {
    for (const [position, lap] of laps.entries()) {
      const stored = readFileSync(lap.recorded.path);
      const index = await getLapSliceIndex(lap.recorded.lapId);
      if (!index?.payload) continue;
      const growth = stored.length / gzipSync(lap.original).length - 1;
      const share = index.payload.length / stored.length;
      const slices = locateGzipMembers(stored)!.length;
      console.log(`[parity] ${item.game} | ${item.recording} | lap ${position + 1}: ${lap.packets.length} packets | ${slices} slices | growth ${(growth * 100).toFixed(2)}% | index ${(share * 100).toFixed(2)}%`);
      if (position !== item.sizeLap) continue;
      expect(growth).toBeLessThanOrEqual(MAX_FILE_GROWTH);
      expect(share).toBeLessThanOrEqual(MAX_INDEX_SHARE);
    }
  });

  test("S8 reprocessing and deleting a lap drop its slices from memory", async () => {
    const { lap: { before, recorded: { lapId } }, source } = sliced[0]!;
    const cached = () => source.index.slices.filter((_, slice) => sliceCacheGet(lapId, slice, source.publicationIdentity)).length;
    const wholeLap = { axis: "time", start: -1_000_000, end: 1_000_000 } as const;
    cacheDelete(lapId);
    expect((await readRange(lapId, wholeLap)).source).toBe("slices");
    expect(cached()).toBeGreaterThan(0);
    await reprocessSession(before.sessionId);
    expect(cached()).toBe(0);
    if (!item.reprocessLosesLaps) {
      const { packets } = await readRange(lapId, wholeLap);
      const { telemetry } = await loadWholeLap(lapId);
      expect(packets.length).toBe(telemetry.length);
      expectSamePackets(withoutOpponents(packets), withoutOpponents(telemetry), 0, `lap ${lapId}`);
      await readRange(lapId, wholeLap);
    }
    expect(await deleteLap(lapId)).toBe(true);
    expect(cached()).toBe(0);
    expect(await getLapSliceIndex(lapId)).toBeUndefined();
    expect(await readLapRange(lapId, wholeLap)).toBeNull();
  }, 60_000);
});

function longestStandstill(packets: readonly TelemetryPacket[]): { first: number; count: number } {
  let longest = { first: 0, count: 0 };
  let first = 0;
  for (let index = 0; index <= packets.length; index++) {
    if (index < packets.length && packets[index]!.Speed < 0.1) continue;
    if (index - first > longest.count) longest = { first, count: index - first };
    first = index + 1;
  }
  return longest;
}

describe("gt7 generated frames", () => {
  test("the full suite falls back to whole laps", async () => {
    await whileGt7Runs(async () => {
      const capture = await recordCapture("gt7", gt7Frames({ laps: 3, framesPerLap: 3_600 }));
      // The lap loader gives the GT7 parser no recorded time, so it falls back to the system clock.
      const now = new Date();
      const withFixedClock = async <T>(work: () => Promise<T>): Promise<T> => {
        setSystemTime(now);
        try {
          return await work();
        } finally {
          setSystemTime();
        }
      };
      try {
        const laps = await withFixedClock(() => loadLaps(capture));
        expect(laps.length).toBeGreaterThanOrEqual(2);
        await runUserCompressionNow();
        for (const { recorded: { lapId, path }, original, before, packets } of laps) {
          expect(gunzipSync(readFileSync(path)).equals(original)).toBe(true);
          expect(await getLapSliceIndex(lapId)).toBeUndefined();
          expectSamePackets((await withFixedClock(() => loadWholeLap(lapId))).telemetry, before.telemetry, 0, `lap ${lapId}`);
          const positions = wholeLapPositions(before, "time");
          const random = seededRandom(RANDOM_SEED);
          const windows = Array.from({ length: RANDOM_WINDOWS }, () => random() * 57).map((start) => ({ axis: "time" as const, start, end: start + 3 }));
          for (const window of windows) await withFixedClock(() => expectRange(lapId, packets, positions, window, "whole-lap"));
          cacheDelete(lapId);
        }
        console.log(`[parity] gt7 | generated | ${laps.length} laps | whole-lap loads`);
      } finally {
        await capture.dispose();
      }
    });
  }, SETUP_MS);
});
