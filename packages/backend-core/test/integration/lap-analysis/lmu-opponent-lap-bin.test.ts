import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createLmuOpponentFrameEncoder, decodeLmuOpponentLapBin, decodeLmuPlayerLapBin, LmuLapBinError, LmuOpponentLapWriter, LmuPlayerLapWriter,
  projectLmuOpponentContext,
} from "@raceiq/backend-core/lap-analysis/lmu-opponent-lap-bin";
import { LmuOpponentLapIndexer, type LmuOpponentFrame } from "@raceiq/backend-core/lap-analysis/lmu-opponent-laps";
import type { LmuCompetitor, LmuLiveContext } from "@raceiq/shared/telemetry/lmu";
import { createLmuContextDecoder, encodeLmuContext } from "@raceiq/shared/telemetry/lmu-context";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";

const OPPONENT = { vehicleId: 7, incarnation: 2 };
const PLAYER_ID = 1;
const ACQUISITION_KEY = "acquisition";
const NO_LIMIT = { maxSegmentFrames: 1024, maxSegmentBytes: 64 * 1024 * 1024 };

function resolved(semanticId: string, value: unknown, unit: string | null): ResolvedValue<unknown> {
  return {
    semanticId, value, unit, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh",
    confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
    provenance: {
      simulator: "lmu", parserId: "test", parserVersion: "1", resolverVersion: "1", catalogVersion: "1", catalogHash: "hash",
      observedAt: { domain: "monotonic", nanoseconds: 12_345_678_901_234_567n },
    },
    schemaVersion: "1", limitations: [],
  };
}

function car(vehicleId: number, incarnation: number, distance: number, lap = 1): LmuCompetitor {
  return Object.freeze({
    vehicleId, incarnation, isPlayer: vehicleId === PLAYER_ID,
    channels: Object.freeze({
      "race.competitor.lap-distance": resolved("race.competitor.lap-distance", distance, "m"),
      "race.competitor.current-lap-number": resolved("race.competitor.current-lap-number", lap, null),
    }),
  });
}

const decodeContext = createLmuContextDecoder();
/** One wire array for every frame, as the recording stores it. */
const supplemental = encodeLmuContext({
  schemaVersion: 1, status: "active", playerVehicleId: PLAYER_ID,
  key: { sessionKey: ACQUISITION_KEY, captureSequence: "0", frameTime: { domain: "wall-clock", milliseconds: 0 } },
  supplemental: [{
    semanticId: "lmu.rest.session.private-qualifying", endpoint: "/rest/sessions", method: "GET", sessionKey: ACQUISITION_KEY,
    vehicleId: null, applicability: "session", acquiredAt: { domain: "wall-clock", milliseconds: 1 }, responseVersion: null,
    observation: resolved("lmu.rest.session.private-qualifying", true, null),
  }],
}).supplemental;

function frame(index: number, opponent: LmuCompetitor): LmuOpponentFrame {
  const key = {
    sessionKey: ACQUISITION_KEY, captureSequence: String(100 + index),
    frameTime: { domain: "wall-clock" as const, milliseconds: 1_000 + index },
  };
  const context = decodeContext({ schemaVersion: 1, status: "active", playerVehicleId: PLAYER_ID, key, supplemental });
  if (!context) throw new Error("Fixture context is invalid");
  const competitors = [car(3, 0, index), car(PLAYER_ID, 0, index), opponent];
  const lmuContext: LmuLiveContext = { ...context, competitors };
  return { sessionKey: "derived", captureSequence: key.captureSequence, frameTime: 1_000 + index, competitors, trackLengthMeters: 1_000, lmuContext };
}

/** The part of a source frame that belongs in the opponent's file. */
const stored = (source: LmuOpponentFrame): LmuOpponentFrame => ({
  sessionKey: source.sessionKey, captureSequence: source.captureSequence, frameTime: source.frameTime,
  competitors: source.competitors.filter((entry) => entry.vehicleId === OPPONENT.vehicleId),
  lmuContext: projectLmuOpponentContext(source.lmuContext!, OPPONENT),
});

function reasonOf(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof LmuLapBinError ? error.reason : `unexpected ${String(error)}`;
  }
}

describe("LMU opponent lap file", () => {
  let directory: string;
  let files = 0;
  beforeAll(() => { directory = mkdtempSync(join(tmpdir(), "raceiq-lmu-lap-bin-")); });
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  const nextPath = () => join(directory, `${files++}.bin`);
  const header = (first: LmuOpponentFrame) => ({
    sourceRevision: "revision", opponentLapId: "a".repeat(64), sessionKey: first.sessionKey, ...OPPONENT, lapNumber: 1,
    startSequence: first.captureSequence,
  });

  /** Each entry of `samples` is one sample, so a repeated frame is a frame the lap samples twice. */
  async function writeLap(samples: readonly LmuOpponentFrame[], limits = NO_LIMIT) {
    const path = nextPath();
    const encode = createLmuOpponentFrameEncoder();
    const writer = new LmuOpponentLapWriter(path, "laps/0.bin", header(samples[0]!), limits);
    const encoded = new Map<LmuOpponentFrame, ReturnType<typeof encode>>();
    for (const sample of samples) {
      const source = encoded.get(sample) ?? encode(sample, encoded.size);
      encoded.set(sample, source);
      await writer.sample(source);
    }
    const artifact = await writer.finish({ endSequence: samples.at(-1)!.captureSequence, coverage: "complete", validity: "unknown" });
    return { artifact, bytes: readFileSync(path) };
  }

  test("holds only its own lap and decodes alone when shared values cross a segment boundary", async () => {
    const parked = car(OPPONENT.vehicleId, OPPONENT.incarnation, 5);
    const source = Array.from({ length: 8 }, (_, index) => frame(index, index < 6 ? parked : car(OPPONENT.vehicleId, OPPONENT.incarnation, index)));
    const samples = [...source.slice(0, 5), source[4]!, ...source.slice(5)];
    const { artifact, bytes } = await writeLap(samples, { ...NO_LIMIT, maxSegmentFrames: 3 });

    expect(artifact).toEqual({
      file: "laps/0.bin", byteLength: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), frameCount: 8, segmentCount: 3,
    });
    const lap = decodeLmuOpponentLapBin(bytes);
    expect(lap.header).toEqual(header(source[0]!));
    expect(lap.footer).toEqual({ endSequence: "107", coverage: "complete", validity: "unknown", frameCount: 8, segmentCount: 3 });
    expect(lap.frames).toEqual(samples.map(stored));
    expect(lap.frames[0]!.lmuContext!.supplemental).toHaveLength(1);
    expect(lap.frames[0]!.lmuContext!.competitors!.map(({ vehicleId, channels }) => [vehicleId, Object.keys(channels).length]))
      .toEqual([[PLAYER_ID, 0], [OPPONENT.vehicleId, 2]]);
  });

  test("keeps every sample of a car listed twice in a frame that has no acquisition context", async () => {
    const source = Array.from({ length: 3 }, (_, index): LmuOpponentFrame => ({
      sessionKey: "derived", captureSequence: String(100 + index), frameTime: 1_000 + index,
      competitors: [
        car(OPPONENT.vehicleId, OPPONENT.incarnation, index), car(PLAYER_ID, 0, index), car(OPPONENT.vehicleId, OPPONENT.incarnation, index + 0.5),
        car(OPPONENT.vehicleId, OPPONENT.incarnation + 1, index),
      ],
    }));
    const samples = source.flatMap((entry) => [entry, entry]);
    const { artifact, bytes } = await writeLap(samples);
    expect(artifact.frameCount).toBe(3);
    expect(decodeLmuOpponentLapBin(bytes).frames).toEqual(samples.map((entry) => ({ ...entry, competitors: [entry.competitors[0]!, entry.competitors[2]!] })));
  });

  test("starts a new segment before the byte limit and refuses a record that cannot fit", async () => {
    const source = Array.from({ length: 40 }, (_, index) => frame(index, car(OPPONENT.vehicleId, OPPONENT.incarnation, index)));
    const { artifact, bytes } = await writeLap(source, { ...NO_LIMIT, maxSegmentBytes: 8_000 });
    expect(artifact.segmentCount).toBeGreaterThan(1);
    expect(decodeLmuOpponentLapBin(bytes).frames).toEqual(source.map(stored));
    await expect(writeLap(source, { ...NO_LIMIT, maxSegmentBytes: 100 })).rejects.toMatchObject({ reason: "too-large" });
  });

  test("rejects every truncation, trailing bytes, another version and the other file kind", async () => {
    const source = Array.from({ length: 4 }, (_, index) => frame(index, car(OPPONENT.vehicleId, OPPONENT.incarnation, index)));
    const { bytes } = await writeLap(source, { ...NO_LIMIT, maxSegmentFrames: 2 });
    const reasons = new Set(Array.from({ length: bytes.length }, (_, length) => reasonOf(() => decodeLmuOpponentLapBin(bytes.subarray(0, length)))));
    expect([...reasons]).toEqual(["corrupt"]);
    expect(reasonOf(() => decodeLmuOpponentLapBin(Buffer.concat([bytes, Buffer.from([0])])))).toBe("corrupt");
    const newer = Buffer.from(bytes);
    newer.writeUInt16LE(2, 8);
    expect(reasonOf(() => decodeLmuOpponentLapBin(newer))).toBe("corrupt");
    expect(reasonOf(() => decodeLmuPlayerLapBin(bytes))).toBe("corrupt");
  });

  test("discarding a lap deletes what was already written", async () => {
    const path = nextPath();
    const source = Array.from({ length: 4 }, (_, index) => frame(index, car(OPPONENT.vehicleId, OPPONENT.incarnation, index)));
    const encode = createLmuOpponentFrameEncoder();
    const writer = new LmuOpponentLapWriter(path, "laps/0.bin", header(source[0]!), { ...NO_LIMIT, maxSegmentFrames: 1 });
    for (const [index, sample] of source.entries()) await writer.sample(encode(sample, index));
    expect(existsSync(path)).toBe(true);
    await writer.discard();
    expect(existsSync(path)).toBe(false);
  });

  test("player rows keep the acquisition key when capture sequences restart", async () => {
    const path = nextPath();
    const parked = car(PLAYER_ID, 0, 1);
    const rows = [
      { sessionKey: "first", captureSequence: "1", competitor: parked },
      { sessionKey: "first", captureSequence: "2", competitor: parked },
      { sessionKey: "second", captureSequence: "1", competitor: parked },
      { sessionKey: "second", captureSequence: "2", competitor: car(PLAYER_ID, 0, 2) },
    ];
    const writer = new LmuPlayerLapWriter(path, "player-laps/0.bin", { sourceRevision: "revision", playerLapId: 9 }, { ...NO_LIMIT, maxSegmentFrames: 2 });
    for (const { competitor, ...key } of rows) await writer.append({ ...key, frameTime: { domain: "wall-clock", milliseconds: 1 } }, competitor);
    await writer.finish();
    const lap = decodeLmuPlayerLapBin(readFileSync(path));
    expect(lap.header).toEqual({ sourceRevision: "revision", playerLapId: 9 });
    expect(lap.rows).toEqual(rows);
  });
});

test("the frame that ends an opponent lap also starts the next one, and a lap of one sample is discarded", () => {
  const indexer = new LmuOpponentLapIndexer();
  const push = (index: number, distance: number, lap: number) => indexer.push(frame(index, car(OPPONENT.vehicleId, OPPONENT.incarnation, distance, lap)), index)
    .filter((event) => event.kind !== "sample" || event.start.vehicleId === OPPONENT.vehicleId)
    .filter((event) => event.kind !== "complete" || event.record.vehicleId === OPPONENT.vehicleId);
  const opened = push(0, 10, 1)[0]!.lap;
  push(1, 500, 1);
  push(2, 980, 1);
  const crossing = push(3, 5, 2);
  expect(crossing.map(({ kind, lap }) => [kind, lap === opened])).toEqual([["sample", true], ["complete", true], ["sample", false]]);
  expect(crossing[1]).toMatchObject({ record: { coverage: "complete", startSequence: "100", endSequence: "103", firstFrameIndex: 0, lastFrameIndex: 3 } });
  expect(indexer.finish()).toContainEqual({ kind: "discard", lap: crossing[2]!.lap });
});
