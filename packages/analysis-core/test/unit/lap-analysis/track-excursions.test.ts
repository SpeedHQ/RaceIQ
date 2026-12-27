import { describe, expect, test } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { trackExcursions, wheelsOutside, type TrackCorridor } from "../../../src/racing/analysis/laps/track-excursions";

const RADIUS = 200;
const HALF_WIDTH = 6;
const STATIONS = 400;

/** Counter-clockwise ring track, 12 m wide, with a pit lane along the inside of the first quarter. */
function ringCorridor(): TrackCorridor {
  const at = (radius: number, i: number) => {
    const angle = (i / STATIONS) * Math.PI * 2;
    return { x: radius * Math.cos(angle), z: radius * Math.sin(angle) };
  };
  const stations = Array.from({ length: STATIONS }, (_, i) => i);
  return {
    leftEdge: stations.map((i) => at(RADIUS - HALF_WIDTH, i)),
    rightEdge: stations.map((i) => at(RADIUS + HALF_WIDTH, i)),
    pitLane: stations.slice(0, STATIONS / 4).map((i) => at(RADIUS - 20, i)),
  };
}

/** Car on the ring at `angle`, `radius` from the centre, pointing along the direction of travel. */
function packetAt(angle: number, radius: number): TelemetryPacket {
  const x = radius * Math.cos(angle);
  const z = radius * Math.sin(angle);
  // Travel direction for increasing angle is (-sin, cos); forward = (sin Yaw, cos Yaw).
  const yaw = Math.atan2(-Math.sin(angle), Math.cos(angle));
  return { PositionX: x, PositionZ: z, Yaw: yaw } as TelemetryPacket;
}

function lap(radiusAt: (frame: number) => number, frames = 1000, startAngle = Math.PI): TelemetryPacket[] {
  return Array.from({ length: frames }, (_, frame) => packetAt(startAngle + (frame / frames) * Math.PI * 2, radiusAt(frame)));
}

const dt = (frames: number) => new Array<number>(frames).fill(0.05);

describe("wheels outside the track corridor", () => {
  test("counts all four wheels once the car is wholly beyond the edge, across the lap wrap", () => {
    const packets = lap((frame) => (frame >= 450 && frame < 470 ? RADIUS + HALF_WIDTH + 3 : RADIUS));
    const wheels = wheelsOutside(packets, ringCorridor());
    expect(Array.from(wheels.count.slice(455, 465))).toEqual(new Array(10).fill(4));
    expect(wheels.count.every((count, frame) => count === 0 || (frame >= 450 && frame < 470))).toBe(true);
    expect(trackExcursions(wheels, dt(packets.length))).toEqual([{ start: 450, end: 469, maxWheelsOut: 4 }]);
  });

  test("counts only the wheels on the outside when the car straddles the edge", () => {
    const packets = lap((frame) => (frame >= 450 && frame < 470 ? RADIUS + HALF_WIDTH : RADIUS));
    const [excursion] = trackExcursions(wheelsOutside(packets, ringCorridor()), dt(packets.length));
    expect(excursion.maxWheelsOut).toBe(2);
  });

  test("merges short re-entries, drops single-frame flickers, and ignores the pit lane", () => {
    const off = RADIUS + HALF_WIDTH + 3;
    const packets = lap((frame) => {
      if (frame >= 100 && frame < 110) return off;
      if (frame >= 112 && frame < 120) return off;
      if (frame === 300) return off;
      return RADIUS;
    });
    const corridor = ringCorridor();
    const excursions = trackExcursions(wheelsOutside(packets, corridor), dt(packets.length));
    expect(excursions).toEqual([{ start: 100, end: 119, maxWheelsOut: 4 }]);

    // A start angle of 0 puts frames 0–249 alongside the pit lane on the inside of the first quarter.
    const pitEntry = lap((frame) => (frame >= 20 && frame < 200 ? RADIUS - 18 : RADIUS), 1000, 0);
    expect(trackExcursions(wheelsOutside(pitEntry, corridor), dt(pitEntry.length))).toEqual([]);
  });

  test("ACC packets without a pit status are not pit-masked", () => {
    const off = RADIUS + HALF_WIDTH + 3;
    const packets = lap((frame) => (frame >= 450 && frame < 470 ? off : RADIUS)).map((packet) => ({ ...packet, acc: {} }) as unknown as TelemetryPacket);
    expect(trackExcursions(wheelsOutside(packets, ringCorridor()), dt(packets.length))).toEqual([{ start: 450, end: 469, maxWheelsOut: 4 }]);
  });
});
