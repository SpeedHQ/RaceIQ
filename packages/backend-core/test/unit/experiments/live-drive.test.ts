import { expect, test } from "bun:test";
import { continuesDrive, PitSignal } from "@raceiq/backend-core/experiments/live-drive";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

const f1 = (driverStatus: number, pitLaneTimerActive = 0) =>
  ({ gameId: "f1-2025", f1: { driverStatus, pitLaneTimerActive } }) as TelemetryPacket;

test("an F1 car in the garage is in the pits although the pit lane timer stands still", () => {
  const garage = new PitSignal();
  expect(garage.observe(f1(0))).toBe("first-seen");
  expect(garage.inPits).toBe(true);
  const track = new PitSignal();
  track.observe(f1(4));
  expect(track.inPits).toBe(false);
});

test("a game without a pit signal leaves the pits unknown", () => {
  const signal = new PitSignal();
  expect(signal.observe({ gameId: "acc" } as TelemetryPacket)).toBeNull();
  expect(signal.inPits).toBeNull();
});

test("a session id decides whether the drive goes on; without one the lap clock does", () => {
  const packet = (LapNumber: number, CurrentLap: number, sessionUID?: string) => ({ LapNumber, CurrentLap, sessionUID }) as TelemetryPacket;
  const named = { sessionId: 1, sessionUID: "a", lapNumber: 4, lapClockSec: 30 };
  expect(continuesDrive(named, packet(1, 0, "a"))).toBe(true);
  expect(continuesDrive(named, packet(5, 0, "b"))).toBe(false);
  const unnamed = { ...named, sessionUID: undefined };
  expect(continuesDrive(unnamed, packet(4, 31))).toBe(true);
  expect(continuesDrive(unnamed, packet(5, 2))).toBe(true);
  expect(continuesDrive(unnamed, packet(4, 29))).toBe(false);
  expect(continuesDrive(unnamed, packet(1, 60))).toBe(false);
});
