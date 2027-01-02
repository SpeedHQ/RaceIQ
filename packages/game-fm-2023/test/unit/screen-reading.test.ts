import { expect, test } from "bun:test";
import type { ScreenReading } from "@raceiq/shared/telemetry/live/screen-standings";
import { forzaParser } from "../../src/game-parser";
import { withScreenReading } from "../../src/screen-reading";

const game = Buffer.alloc(331, 7);
game.writeInt32LE(1, 0);
const UNKNOWN: ScreenReading = { totalLaps: null, tireCompound: null, penalty: null };
const store = (reading: Partial<ScreenReading> | null, frame = game) => withScreenReading(frame, () => reading && { ...UNKNOWN, ...reading });
const screenOf = (frame: Buffer) => {
  const packet = forzaParser.tryParse(frame, null)!;
  return [packet.screenTotalLaps, packet.screenTireCompound, packet.screenPenalty];
};

test("a recorded frame keeps the game's bytes and returns every value as it was read", () => {
  expect(screenOf(store({ totalLaps: 300, tireCompound: "wet", penalty: { kind: "time", seconds: 2.25 } }))).toEqual([300, "wet", { kind: "time", seconds: 2.25 }]);
  expect(screenOf(store({ tireCompound: "soft", penalty: "none" }))).toEqual([undefined, "soft", null]);
  expect(screenOf(store({ penalty: { kind: "drive-through" } }))).toEqual([undefined, undefined, { kind: "drive-through" }]);
  for (const unit of ["mi", "km"] as const) {
    expect(screenOf(store({ penalty: { kind: "distance", value: 0.1, unit } }))[2]).toEqual({ kind: "distance", value: 0.1, unit });
  }
  const stored = store({ totalLaps: 13 });
  expect(stored.subarray(0, game.length).equals(game)).toBe(true);
  expect({ ...forzaParser.tryParse(stored, null), screenTotalLaps: undefined }).toEqual({ ...forzaParser.tryParse(game, null)!, screenTotalLaps: undefined });
});

test("a frame without a reading stays exactly as the game sent it", () => {
  expect(store(null)).toBe(game);
  expect(store({})).toBe(game);
  expect(screenOf(game)).toEqual([undefined, undefined, undefined]);
  const dash = Buffer.alloc(324);
  expect(store({ totalLaps: 13 }, dash)).toBe(dash);
});

test("extra bytes that are not a known reading are ignored", () => {
  const newer = Buffer.from(store({ totalLaps: 13 }));
  newer.writeUInt8(2, game.length + 4);
  expect(screenOf(newer)).toEqual([undefined, undefined, undefined]);
  expect(screenOf(Buffer.concat([game, Buffer.alloc(17)]))).toEqual([undefined, undefined, undefined]);
});
