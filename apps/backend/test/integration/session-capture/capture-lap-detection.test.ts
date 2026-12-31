import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { encodeFrameLength, encodeMetaFrame, encodeSegmentBoundaryFrame, encodeSegmentContextEndFrame, encodeSegmentContextFrame, iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initServerGameAdapters } from "../../../src/games/init";
import { detectCaptureLaps } from "@raceiq/backend-core/session-capture/capture-lap-detection";

initGameAdapters();
initServerGameAdapters();

// ACC Brands Hatch capture: this frame resets the lap clock at the end of lap 3,
// before the game reports the completed lap time.
const LAP_3_RESET_OFFSET = 63_967_244;

test("a segment boundary delivers a completed lap still waiting for its reported time", async () => {
  const source = gunzipSync(readFileSync(join(import.meta.dir, "../../../../../packages/test-fixtures/artifacts/sessions/acc-2026-04-23T16-42-16-158Z.bin.gz")));
  const resetEnd = LAP_3_RESET_OFFSET + 4 + source.readUInt32LE(LAP_3_RESET_OFFSET);
  // The next segment starts a fresh detector, so the reported lap time never reaches the old one.
  const nextSegmentLimit = resetEnd + 200_000;
  let frameCount = 0;
  let nextSegmentEnd = resetEnd;
  for (const record of iterateSessionCaptureRecords(source)) {
    if (record.kind !== "frame") continue;
    if (record.endOffset > nextSegmentLimit) break;
    frameCount++;
    nextSegmentEnd = record.endOffset;
  }
  const directory = mkdtempSync(join(tmpdir(), "raceiq-capture-lap-detection-"));
  try {
    const capture = join(directory, "acc-boundary.bin.gz");
    writeFileSync(capture, gzipSync(Buffer.concat([
      encodeMetaFrame(frameCount),
      source.subarray(12, resetEnd),
      encodeSegmentBoundaryFrame(),
      source.subarray(resetEnd, nextSegmentEnd),
    ])));
    const db = new CapturingDbAdapter();
    const replay = await detectCaptureLaps({ rawFile: capture, source: null, gameId: "acc", carId: "33", trackId: "8" } as never, getServerGame("acc"), db, { allowLegacyFullFrames: true });
    const completed = db.laps.filter(lap => lap.lapNumber <= 3);
    expect(completed.map(lap => [lap.lapNumber, lap.lapTime, lap.rawByteOffset, lap.rawFrameCount, replay!.ownedCloseLaps.has(lap)])).toEqual([
      [1, 132.18, 12, 7339, true],
      [2, 90.572, 22_780_268, 5769, true],
      [3, 118.377, 40_687_244, 7500, true],
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 120_000);

// AC Evo wraps its track position past the line 1-2 frames before the lap clock resets, so a
// segment can end while the car is past the line but the clock has not reset yet.
function acEvoLapEndingPastTheLine(framesPastLine: number): TelemetryPacket[] {
  const frame = (CurrentLap: number, normalizedCarPosition: number, distance: number): TelemetryPacket => ({
    gameId: "ac-evo", carId: "car", trackId: "track", LapNumber: 1, CurrentLap, LastLap: 0, Speed: 40, IsRaceOn: 1,
    DistanceTraveled: distance, TimestampMS: 1_000, acc: { isValidLap: true, acEvo: { normalizedCarPosition } },
  } as unknown as TelemetryPacket);
  const frames: TelemetryPacket[] = [];
  for (let clock = 0; clock < 92; clock++) frames.push(frame(clock, clock / 92.421, clock * 40));
  frames.push(frame(92.420, 0.9999, 3_697), frame(92.446, 0.0003, 3_698));
  for (let index = 1; index < framesPastLine; index++) frames.push(frame(92.446 + index * 0.026, 0.0003 + index * 0.0003, 3_698 + index));
  return frames;
}

test.each([1, 3, 8])("a segment boundary %i frame(s) past the line delivers the lap that ended at the crossing", async (framesPastLine) => {
  const packets = acEvoLapEndingPastTheLine(framesPastLine);
  const base = getServerGame("ac-evo");
  const game: ServerGameAdapter = { ...base, tryParse: (buffer) => packets[buffer.readUInt32LE(0)] ?? null };
  const frames = packets.map((_, index) => {
    const payload = Buffer.alloc(4);
    payload.writeUInt32LE(index, 0);
    return Buffer.concat([encodeFrameLength(payload.length), payload]);
  });
  const directory = mkdtempSync(join(tmpdir(), "raceiq-capture-lap-detection-"));
  try {
    const capture = join(directory, "ac-evo-boundary.bin.gz");
    writeFileSync(capture, gzipSync(Buffer.concat([encodeMetaFrame(frames.length), ...frames, encodeSegmentBoundaryFrame()])));
    const db = new CapturingDbAdapter();
    await detectCaptureLaps({ rawFile: capture, source: null, gameId: "ac-evo", carId: "car", trackId: "track" } as never, game, db, { allowLegacyFullFrames: true });
    expect(db.laps.map(lap => [lap.lapNumber, lap.rawFrameCount, lap.rawByteOffset])).toEqual([[1, 93, 12]]);
    expect(db.laps[0]!.lapTime).toBeCloseTo(92.420 + 0.026 * 0.0001 / 0.0004, 3);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

async function replayAcEvoRecords(records: (index: number) => Buffer[], frameCount: number, options: Parameters<typeof detectCaptureLaps>[3]) {
  const packets = acEvoLapEndingPastTheLine(1);
  const game: ServerGameAdapter = { ...getServerGame("ac-evo"), tryParse: (buffer) => packets[buffer.readUInt32LE(0)] ?? null };
  const directory = mkdtempSync(join(tmpdir(), "raceiq-capture-lap-detection-"));
  try {
    const capture = join(directory, "ac-evo.bin.gz");
    writeFileSync(capture, gzipSync(Buffer.concat([encodeMetaFrame(frameCount), ...Array.from({ length: frameCount }, (_, index) => records(index)).flat()])));
    const db = new CapturingDbAdapter();
    const result = await detectCaptureLaps({ rawFile: capture, source: null, gameId: "ac-evo", carId: "car", trackId: "track" } as never, game, db, { allowLegacyFullFrames: true, ...options });
    return { result, laps: db.laps };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function numberedFrame(index: number): Buffer[] {
  const payload = Buffer.alloc(4);
  payload.writeUInt32LE(index, 0);
  return [encodeFrameLength(payload.length), payload];
}

test("stopping between batches ends the replay without delivering the unfinished lap", async () => {
  const ordinals: number[] = [];
  let batches = 0;
  const { result, laps } = await replayAcEvoRecords(numberedFrame, 40, {
    batchSize: 4,
    onFrame: (_offset, ordinal) => { ordinals.push(ordinal); },
    onFrameBatch: async () => ++batches < 2,
  });
  expect(result).toBeNull();
  expect(ordinals).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  expect(laps).toEqual([]);
});

test("context frames count as source records but are never reported as owned telemetry", async () => {
  const ordinals: number[] = [];
  const ownedClocks: number[] = [];
  const { result } = await replayAcEvoRecords((index) => index === 3
    ? [encodeSegmentContextFrame(), ...numberedFrame(index), encodeSegmentContextEndFrame()]
    : numberedFrame(index), 6, {
    onFrame: (_offset, ordinal) => { ordinals.push(ordinal); },
    onOwnedPacket: (packet) => { ownedClocks.push(packet.CurrentLap); },
  });
  expect(result).not.toBeNull();
  expect(ordinals).toEqual([0, 1, 2, 3, 4, 5]);
  expect(ownedClocks).toEqual([0, 1, 2, 4, 5]);
});
