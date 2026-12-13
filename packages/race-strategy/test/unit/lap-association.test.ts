import { describe, expect, test } from "bun:test";
import type { Row } from "@libsql/client";
import type { CapturedLap } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { associateRecordedLaps } from "../../server/strategy-rebuild";

const captured = (startOffset: number | null, frameCount: number, lapNumber: number): CapturedLap =>
  ({ rawByteOffset: startOffset, rawFrameCount: frameCount, lapNumber }) as CapturedLap;
const contribution = (lapNumber: number, startOffset: number | null, frameCount: number) =>
  ({ lapNumber, window: captured(startOffset, frameCount, lapNumber) });
const stored = (id: number, startOffset: number | null, frameCount: number, lapNumber: number): Row =>
  ({ id, raw_byte_offset: startOffset, raw_frame_count: frameCount, lap_number: lapNumber });

describe("recorded lap association", () => {
  test("associates a recorded lap whose stored window is identical", () => {
    expect(associateRecordedLaps([contribution(2, 500, 100)], [stored(20, 500, 100, 2)])).toEqual([20]);
  });

  test("associates a first lap whose stored window carries an untimed lead-in ending where the replay does", () => {
    const contributions = [contribution(1, 500, 100), contribution(2, 600, 100)];
    const laps = [stored(11, 100, 500, 1), stored(12, 600, 100, 2)];
    const proof = { lap: contributions[0]!.window, startOffset: 100, frameCount: 500, nextOffset: 600 };
    expect(associateRecordedLaps(contributions, laps, proof)).toEqual([11, 12]);
    expect(() => associateRecordedLaps(contributions, laps)).toThrow();
    for (const count of [101, 499, 501, 9999]) {
      expect(() => associateRecordedLaps(contributions, [stored(11, 100, count, 1), laps[1]!], proof)).toThrow();
    }
    expect(() => associateRecordedLaps(contributions, laps, { ...proof, nextOffset: 590 })).toThrow();
    expect(() => associateRecordedLaps(contributions, [...laps, stored(13, 90, 510, 1)], proof)).toThrow();
    expect(() => associateRecordedLaps(contributions.slice(0, 1), laps, proof)).toThrow();
    expect(() => associateRecordedLaps([contribution(0, 10, 10), ...contributions], [stored(9, 10, 10, 0), ...laps], proof)).toThrow();
  });

  test("rejects ambiguous exact identities and repeated use of one binding", () => {
    const lap = contribution(1, 100, 50);
    const row = stored(1, 100, 50, 1);
    expect(() => associateRecordedLaps([lap], [row, stored(2, 100, 50, 1)])).toThrow(/ambiguous/);
    expect(() => associateRecordedLaps([lap, lap], [row])).toThrow();
  });

  test("aborts when the stored lap with the same number starts later than the recorded window", () => {
    const contributions = [contribution(1, 500, 100), contribution(2, 600, 100)];
    const laps = [stored(11, 600, 100, 1), stored(12, 700, 100, 2)];
    expect(() => associateRecordedLaps(contributions, laps)).toThrow(/could not associate recorded lap 1/);
  });

  test("aborts when the stored lap with the same number spans fewer frames than the recorded window", () => {
    const contributions = [contribution(1, 500, 100), contribution(2, 600, 100)];
    const laps = [stored(11, 400, 50, 1), stored(12, 600, 100, 2)];
    expect(() => associateRecordedLaps(contributions, laps)).toThrow(/could not associate recorded lap 1/);
  });

  test("aborts when a leading superset ends at a different position than the recorded window", () => {
    const contributions = [contribution(1, 500, 100), contribution(2, 600, 100)];
    const laps = [stored(11, 100, 200, 1), stored(12, 700, 100, 2)];
    expect(() => associateRecordedLaps(contributions, laps)).toThrow(/could not associate recorded lap 1/);
  });
});
