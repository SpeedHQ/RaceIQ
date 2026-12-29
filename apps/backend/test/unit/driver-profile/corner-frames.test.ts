import { expect, test } from "bun:test";
import { forzaAdapter } from "@raceiq/game-fm-2023-metadata/index";
import type { GameId } from "@raceiq/shared/games/ids";
import { registerGame } from "@raceiq/shared/games/registry";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { cornerFrameColumns, type CornerFrameLap } from "../../../src/driver-profile/corners/frames";

registerGame(forzaAdapter);

const FRAME_MS = 50;
const HAIRPIN = { index: 4, label: "Hairpin", distanceStart: 20, distanceEnd: 50 };
const KINK = { index: 7, label: "Kink", distanceStart: 70, distanceEnd: 90 };

/** Ten frames, 10 m and 50 ms apart, that brake at 20 m, coast at 30 m and accelerate from 40 m. */
const frames = (firstDistance = 0): TelemetryPacket[] => Array.from({ length: 10 }, (_, index) => ({
  TimestampMS: 1_000 + index * FRAME_MS, DistanceTraveled: firstDistance + index * 10,
  Speed: 30 - index, Brake: index === 2 ? 255 : 0, Accel: index === 2 || index === 3 ? 0 : 51 * 3, Steer: index === 1 ? -127 : 0,
  Gear: 3, CurrentEngineRpm: 6_000 + index, PositionX: index * 2, PositionZ: -index,
}) as TelemetryPacket);
const lap = (overrides: Partial<CornerFrameLap> = {}): CornerFrameLap => ({ id: 11, telemetry: frames(), corners: [HAIRPIN], ...overrides });
const values = (column: ArrayLike<number>) => Array.from(column);

test("frames carry their lap, units, turn and phase", () => {
  const columns = cornerFrameColumns([lap(), lap({ id: 12, corners: [KINK, HAIRPIN] })], "fm-2023");
  expect(columns.rows).toBe(20);
  expect(columns.corners).toEqual([{ index: 4, label: "Hairpin" }, { index: 7, label: "Kink" }]);
  expect(values(columns.lapId)).toEqual([...Array(10).fill(11), ...Array(10).fill(12)]);
  expect(values(columns.frame.subarray(8, 12))).toEqual([8, 9, 0, 1]);
  expect(values(columns.corner)).toEqual([-1, -1, 0, 0, 0, -1, -1, -1, -1, -1, -1, -1, 0, 0, 0, -1, -1, 1, 1, -1]);
  expect(values(columns.phase.subarray(0, 6))).toEqual([0, 0, 1, 2, 3, 0]);
  const { floats } = columns;
  expect(floats.t_s[10]).toBe(0);
  expect(floats.t_s[9]).toBeCloseTo(0.45, 5);
  expect(floats.dt_s[3]).toBeCloseTo(0.05, 6);
  expect(floats.throttle[0]).toBeCloseTo(0.6, 6);
  expect(floats.brake[2]).toBe(1);
  expect(floats.steer[1]).toBe(-1);
  expect([floats.speed_mps[4], floats.rpm[4], floats.x[4], floats.z[4]]).toEqual([26, 6_004, 8, -4]);
});

test("distance starts at the first frame of the lap", () => {
  const { floats, corner } = cornerFrameColumns([lap({ telemetry: frames(5_000) })], "fm-2023");
  expect(floats.distance_m[3]).toBe(30);
  expect(corner[2]).toBe(0);
});

test("a lap without corners has no turn and no phase", () => {
  const { corner, phase, corners } = cornerFrameColumns([lap({ corners: [] })], "fm-2023");
  expect(corners).toEqual([]);
  expect(new Set(values(corner))).toEqual(new Set([-1]));
  expect(new Set(values(phase))).toEqual(new Set([0]));
});

test("a frame exactly on a sector end belongs to the next sector, and time after the last one to the last", () => {
  const sectors = (sectorTimes: CornerFrameLap["sectorTimes"]) => values(cornerFrameColumns([lap({ sectorTimes })], "fm-2023").sector);
  expect(sectors([0.05, 0.12, 0.1])).toEqual([1, 2, 2, 2, 3, 3, 3, 3, 3, 3]);
  expect(sectors(null)).toEqual(Array(10).fill(0));
  expect(sectors([0.1, 0, 0.1])).toEqual(Array(10).fill(0));
});

test("steering without a known scale is not measured", () => {
  const { floats } = cornerFrameColumns([lap()], "unregistered" as GameId);
  expect(values(floats.steer).every(Number.isNaN)).toBe(true);
  expect(floats.speed_mps[1]).toBe(29);
});
