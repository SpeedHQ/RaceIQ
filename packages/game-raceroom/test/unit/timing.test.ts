import { raceRoomParser } from "../../src/game-parser";
import { expect, test } from "bun:test";
import { resolveRaceRoomTiming } from "../../src/lap-policy";
import { normalizeRaceRoomFrame } from "../../src/normalizer";
import { encodeRaceRoomFrame } from "../../src/frame";
import { snapshot } from "../snapshot";

function window() {
  const packets = Array.from({ length: 1001 }, (_, i) => {
    const packet = normalizeRaceRoomFrame(encodeRaceRoomFrame(snapshot(3, i / 1001, i > 500), 1760000000000 + i * 60, 1))!;
    packet.CurrentRaceTime = 200 + i * 0.06;
    packet.CurrentLap = i ? -1 : 0;
    return packet;
  });
  const next = { ...packets[0]!, LapNumber: 5, CurrentRaceTime: 260.06, CurrentLap: 0.01, LastLap: 0, TimestampMS: 1760000060060,
    raceroom: { ...packets[0]!.raceroom!, lapFraction: 0.001, previousLapValid: false } };
  return { packets, next };
}
test("native RaceRoom timing has priority even when derivation is unavailable", () => {
  const { next } = window();
  expect(resolveRaceRoomTiming([], { ...next, LastLap: 61 })).toEqual({ seconds: 61, source: "native" });
});
test("confirmed invalid crossing derives duration without reading the invalid current timer", () => {
  const { packets, next } = window();
  expect(resolveRaceRoomTiming(packets, next)?.seconds).toBeCloseTo(60.05, 6);
});
test("incomplete start, identity reset, clock reversal, long gap, pit and valid next lap reject derivation", () => {
  for (const mutate of [
    (w: ReturnType<typeof window>) => { w.packets[0]!.CurrentLap = 12; },
    (w: ReturnType<typeof window>) => { w.next.sessionUID = "reset"; },
    (w: ReturnType<typeof window>) => { w.packets[500]!.CurrentRaceTime = 1; },
    (w: ReturnType<typeof window>) => { w.packets[500]!.TimestampMS += 1000; },
    (w: ReturnType<typeof window>) => { w.packets[500]!.raceroom!.inPits = true; },
    (w: ReturnType<typeof window>) => { w.next.raceroom.previousLapValid = true; },
    (w: ReturnType<typeof window>) => { w.next.LapNumber += 1; },
  ]) {
    const w = window(); mutate(w);
    expect(resolveRaceRoomTiming(w.packets, w.next)).toBeNull();
  }
});

test("pause evidence survives a filtered native frame and prevents timing derivation", () => {
  const state = raceRoomParser.createParserState();
  const before = raceRoomParser.tryParse(encodeRaceRoomFrame(snapshot(3, 0), 1760000000000, 1), state)!;
  const paused = snapshot(3, 0.5);
  paused.writeInt32LE(1, 20);
  expect(raceRoomParser.tryParse(encodeRaceRoomFrame(paused, 1760000000010, 1), state)).toBeNull();
  const after = raceRoomParser.tryParse(encodeRaceRoomFrame(snapshot(4, 0), 1760000000020, 1), state)!;
  const w = window();
  w.packets[0]!.raceroom!.timingContinuity = before.raceroom!.timingContinuity;
  w.next.raceroom = { ...w.next.raceroom, timingContinuity: after.raceroom!.timingContinuity };
  expect(resolveRaceRoomTiming(w.packets, w.next)).toBeNull();
});

test("RaceRoom checkpoints and priming preserve pause state", () => {
  const state = raceRoomParser.createParserState();
  const paused = snapshot(3, 0.5); paused.writeInt32LE(1, 20);
  const frame = encodeRaceRoomFrame(paused, 1760000000010, 1);
  raceRoomParser.primeParserState(frame, state);
  const checkpoint = raceRoomParser.captureParserCheckpoint(state)!;
  expect(raceRoomParser.restoreParserCheckpoint(null, checkpoint)?.timingContinuity).toBe(1);
  expect(raceRoomParser.restoreParserCheckpoint(null, new Uint8Array())?.timingContinuity).toBe(0);
  expect(() => raceRoomParser.restoreParserCheckpoint(null, Uint8Array.of(2,0,0,0,0))).toThrow();
  expect(() => raceRoomParser.restoreParserCheckpoint(null, Uint8Array.of(1))).toThrow();
  expect(raceRoomParser.captureParserCheckpoint({ timingContinuity: -1 })).toBeNull();
  expect(() => raceRoomParser.tryParse(frame, { timingContinuity: 0xffffffff })).toThrow();
});
