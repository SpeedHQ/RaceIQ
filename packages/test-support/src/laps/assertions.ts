import { expect } from "bun:test";
import type { CapturedLap } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

/**
 * Assert that a lap's sector times sum to the total lap time.
 * Skips assertion if sectors are not available.
 *
 * @param lap The lap to validate
 * @param tolerance Floating point tolerance in seconds (default: 0.01s)
 */
export function assertSectorTimesMatchLapTime(lap: CapturedLap, tolerance: number = 0.01): void {
  if (!lap.sectors) return;
  const sectorSum = lap.sectors.reduce((sum, time) => sum + time, 0);
  expect(Math.abs(sectorSum - lap.lapTime)).toBeLessThan(tolerance);
}

/**
 * Assert that a valid lap has non-null sector times and they sum to the lap time.
 * Use this for valid laps where sectors must be computed.
 */
export function assertValidLapHasSectors(lap: CapturedLap, tolerance: number = 0.5): void {
  expect(lap.sectors).not.toBeNull();
  expect(lap.sectors!.length).toBeGreaterThanOrEqual(2);
  expect(lap.sectors!.every((time) => time > 0)).toBe(true);
  const sectorSum = lap.sectors!.reduce((sum, time) => sum + time, 0);
  expect(Math.abs(sectorSum - lap.lapTime)).toBeLessThan(tolerance);
}

/**
 * Assert that a lap's telemetry shows proper start/end times.
 * Detects lap splitting issues by checking that:
 * - Lap starts with CurrentLap time near 0
 * - Lap ends with CurrentLap time near the full lap time (not reset to 0)
 *
 * @param packets Telemetry packets for the lap
 * @param lapTime Total lap time in seconds
 * @param tolerance Floating point tolerance in seconds (default: 0.5s)
 */
export function assertLapTimesProper(
  packets: TelemetryPacket[],
  lapTime: number,
  tolerance: number = 0.5
): void {
  expect(packets.length).toBeGreaterThan(0);

  const firstPacket = packets[0];

  // Lap should start near 0
  expect(firstPacket.CurrentLap).toBeLessThan(tolerance);

  // Peak CurrentLap must match the persisted lap time. The final packet is
  // the finish-line crossing frame (CurrentLap already reset), so use max
  // across the buffer rather than the last sample.
  const peakCurrentLap = Math.max(...packets.map((p) => p.CurrentLap));
  expect(Math.abs(peakCurrentLap - lapTime)).toBeLessThan(tolerance);
}

// ────────────────────────────────────────────────────────────────────────────
// Common assertions for all games
// ────────────────────────────────────────────────────────────────────────────
