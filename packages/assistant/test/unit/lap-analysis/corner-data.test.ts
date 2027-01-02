import { describe, test, expect } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { buildCornerData, computeCornerMetrics, type CornerDef } from "@raceiq/assistant/ai/corner-data";

/**
 * `computeCornerMetrics` is the single source of truth for per-corner telemetry
 * math — consumed by both `buildCornerData` (prompt string) and the
 * `get_corner_metrics` agent tool (structured output). These tests pin the pure
 * math so both consumers stay honest.
 *
 * Speed is `sqrt(Vx^2 + Vy^2 + Vz^2) * factor`, factor = 2.237 (mph) / 3.6 (kmh).
 * By keeping Vy = Vz = 0 the speed of a packet is simply `|Vx| * factor`.
 */

function pkt(overrides: Partial<TelemetryPacket>): TelemetryPacket {
  return {
    gameId: "f1-2025",
    IsRaceOn: 1,
    TimestampMS: 0,
    DistanceTraveled: 0,
    VelocityX: 0,
    VelocityY: 0,
    VelocityZ: 0,
    Gear: 1,
    Accel: 0,
    Brake: 0,
    TireSlipAngleFL: 0,
    TireSlipAngleFR: 0,
    TireSlipAngleRL: 0,
    TireSlipAngleRR: 0,
    ...overrides,
  } as TelemetryPacket;
}

// One corner spanning DistanceTraveled 100..200.
const corner: CornerDef = { index: 1, label: "T1", distanceStart: 100, distanceEnd: 200 };

// Approach packets (0..80) then corner packets (100..200).
// Braking (Brake=200) at 60 and 80 only -> contiguous braking ends 40m before apex.
const speedPackets = () => [
  pkt({ DistanceTraveled: 0, VelocityX: 60, Brake: 0 }),
  pkt({ DistanceTraveled: 20, VelocityX: 60, Brake: 0 }),
  pkt({ DistanceTraveled: 40, VelocityX: 60, Brake: 0 }),
  pkt({ DistanceTraveled: 60, VelocityX: 55, Brake: 200 }),
  pkt({ DistanceTraveled: 80, VelocityX: 52, Brake: 200 }),
  // corner packets (in range 100..200)
  pkt({ DistanceTraveled: 100, VelocityX: 50, Gear: 4, Accel: 0, TireSlipAngleFL: 10, TireSlipAngleFR: 10, TireSlipAngleRL: 2, TireSlipAngleRR: 2 }),
  pkt({ DistanceTraveled: 120, VelocityX: 30, Gear: 3, Accel: 0, TireSlipAngleFL: 10, TireSlipAngleFR: 10, TireSlipAngleRL: 2, TireSlipAngleRR: 2 }),
  pkt({ DistanceTraveled: 140, VelocityX: 20, Gear: 2, Accel: 0, TireSlipAngleFL: 10, TireSlipAngleFR: 10, TireSlipAngleRL: 2, TireSlipAngleRR: 2 }),
  pkt({ DistanceTraveled: 160, VelocityX: 25, Gear: 2, Accel: 200, TireSlipAngleFL: 10, TireSlipAngleFR: 10, TireSlipAngleRL: 2, TireSlipAngleRR: 2 }),
  pkt({ DistanceTraveled: 180, VelocityX: 35, Gear: 3, Accel: 200, TireSlipAngleFL: 10, TireSlipAngleFR: 10, TireSlipAngleRL: 2, TireSlipAngleRR: 2 }),
  pkt({ DistanceTraveled: 200, VelocityX: 45, Gear: 4, Accel: 200, TireSlipAngleFL: 10, TireSlipAngleFR: 10, TireSlipAngleRL: 2, TireSlipAngleRR: 2 }),
];

describe("computeCornerMetrics", () => {
  test("returns [] for empty corners or empty packets", () => {
    expect(computeCornerMetrics(speedPackets(), [])).toEqual([]);
    expect(computeCornerMetrics([], [corner])).toEqual([]);
  });

  test("skips corners with no packets in their distance range", () => {
    const away: CornerDef = { index: 2, label: "T2", distanceStart: 5000, distanceEnd: 5100 };
    const out = computeCornerMetrics(speedPackets(), [corner, away]);
    expect(out).toHaveLength(1);
    expect(out[0].label).toBe("T1");
  });

  test("computes entry/min/exit speed from the corner packets (mph)", () => {
    const [m] = computeCornerMetrics(speedPackets(), [corner], "mph");
    expect(m.entrySpeed).toBeCloseTo(50 * 2.237, 3); // first packet in range
    expect(m.minSpeed).toBeCloseTo(20 * 2.237, 3); // slowest
    expect(m.exitSpeed).toBeCloseTo(45 * 2.237, 3); // last packet in range
  });

  test("scales speed by the kmh factor when requested", () => {
    const [m] = computeCornerMetrics(speedPackets(), [corner], "kmh");
    expect(m.entrySpeed).toBeCloseTo(50 * 3.6, 3);
    expect(m.minSpeed).toBeCloseTo(20 * 3.6, 3);
  });

  test("picks the most common positive gear", () => {
    // gears 4,3,2,2,3,4 -> tie broken toward the first-seen gear (4)
    const [m] = computeCornerMetrics(speedPackets(), [corner]);
    expect(m.gear).toBe(4);
  });

  test("measures brake onset before corner entry", () => {
    // Brake onset at 60, corner entry at 100 -> 40m before entry.
    const [m] = computeCornerMetrics(speedPackets(), [corner]);
    expect(m.brakeOnsetDistanceM).toBeCloseTo(40, 5);
  });

  test("captures brake onset inside corner instead of reporting zero", () => {
    const packets = speedPackets().map((packet) => ({
      ...packet,
      Brake: packet.DistanceTraveled >= 120 && packet.DistanceTraveled <= 140 ? 100 : 0,
    }));
    const [m] = computeCornerMetrics(packets, [corner]);
    expect(m.avgBrake).toBeGreaterThan(0);
    expect(m.brakeOnsetDistanceM).toBe(-20);
  });

  test("uses nearest braking onset when approach contains multiple brake zones", () => {
    const packets = [
      ...speedPackets().filter((packet) => packet.DistanceTraveled <= 80),
      pkt({ DistanceTraveled: 90, VelocityX: 50, Brake: 0 }),
      pkt({ DistanceTraveled: 95, TimestampMS: 400, VelocityX: 48, Brake: 100 }),
      ...speedPackets().filter((packet) => packet.DistanceTraveled >= 100),
    ];
    const [m] = computeCornerMetrics(packets, [corner]);
    expect(m.brakeOnsetDistanceM).toBe(5);
  });

  test("ignores a 6% pedal tap after entry rather than replacing real braking", () => {
    const packets = [
      pkt({ DistanceTraveled: 0, TimestampMS: 0 }),
      pkt({ DistanceTraveled: 20, TimestampMS: 100, Brake: 100 }),
      pkt({ DistanceTraveled: 80, TimestampMS: 1_300, Brake: 80 }),
      pkt({ DistanceTraveled: 90, TimestampMS: 1_500 }),
      pkt({ DistanceTraveled: 100, TimestampMS: 1_700 }),
      pkt({ DistanceTraveled: 110, TimestampMS: 1_900, Brake: 15 }),
      pkt({ DistanceTraveled: 120, TimestampMS: 2_100 }),
    ];
    expect(computeCornerMetrics(packets, [corner])[0].brakeOnsetDistanceM).toBe(80);
  });

  test("joins a one-frame dip during trail braking rather than reporting a second onset", () => {
    const packets = [
      pkt({ DistanceTraveled: 0, TimestampMS: 0 }),
      pkt({ DistanceTraveled: 20, TimestampMS: 100, Brake: 100 }),
      pkt({ DistanceTraveled: 100, TimestampMS: 1_700, Brake: 100 }),
      pkt({ DistanceTraveled: 120, TimestampMS: 2_100, Brake: 12 }),
      pkt({ DistanceTraveled: 121, TimestampMS: 2_117, Brake: 90 }),
      pkt({ DistanceTraveled: 122, TimestampMS: 2_134, Brake: 90 }),
    ];
    expect(computeCornerMetrics(packets, [corner])[0].brakeOnsetDistanceM).toBe(80);
  });

  test("does not attribute earlier corner braking to a flat-out corner, including filtered calls", () => {
    const previous: CornerDef = { index: 1, label: "T1", distanceStart: 100, distanceEnd: 200 };
    const next: CornerDef = { index: 2, label: "T2", distanceStart: 400, distanceEnd: 500 };
    const packets = [
      pkt({ DistanceTraveled: 0, TimestampMS: 0 }),
      pkt({ DistanceTraveled: 100, TimestampMS: 2_000 }),
      pkt({ DistanceTraveled: 150, TimestampMS: 3_000, Brake: 180 }),
      pkt({ DistanceTraveled: 200, TimestampMS: 4_000 }),
      pkt({ DistanceTraveled: 400, TimestampMS: 8_000 }),
      pkt({ DistanceTraveled: 500, TimestampMS: 10_000 }),
    ];
    const metrics = computeCornerMetrics(packets, [previous, next]);
    expect(metrics[0].brakeOnsetDistanceM).toBe(-50);
    expect(metrics[1].brakeOnsetDistanceM).toBeNull();
    const filtered = computeCornerMetrics(packets, [previous, next], "mph", undefined, (definition) => definition.index === next.index);
    expect(filtered).toEqual([metrics[1]]);
  });

  test("braking at 990 m through the 1000 m entry belongs only to T2", () => {
    const previous: CornerDef = { index: 1, label: "T1", distanceStart: 800, distanceEnd: 1000 };
    const next: CornerDef = { index: 2, label: "T2", distanceStart: 1000, distanceEnd: 1100 };
    const packets = [
      pkt({ DistanceTraveled: 0, TimestampMS: 0 }),
      pkt({ DistanceTraveled: 800, TimestampMS: 16_000 }),
      pkt({ DistanceTraveled: 990, TimestampMS: 19_800, Brake: 150 }),
      pkt({ DistanceTraveled: 1000, TimestampMS: 20_000, Brake: 150 }),
      pkt({ DistanceTraveled: 1060, TimestampMS: 21_200, Brake: 75 }),
      pkt({ DistanceTraveled: 1070, TimestampMS: 21_400 }),
      pkt({ DistanceTraveled: 1100, TimestampMS: 22_000 }),
    ];
    expect(computeCornerMetrics(packets, [previous, next]).map(({ brakeOnsetDistanceM }) => brakeOnsetDistanceM)).toEqual([null, 10]);
    const [first] = computeCornerMetrics(packets, [previous, next], "mph", undefined, ({ index }) => index === 1);
    expect(first.brakeOnsetDistanceM).toBeNull();
    const prompt = buildCornerData(packets, [previous, next]);
    expect(prompt).toMatch(/^T1 .*\|\s*unknown \|/m);
    expect(prompt).toMatch(/^T2 .*\|\s*\+10 \|/m);
    expect(prompt).not.toContain("-190");
  });

  test("a sustained brake zone belongs to the first touching corner entered under braking", () => {
    const corners = [
      { index: 1, label: "T1", distanceStart: 800, distanceEnd: 1000 },
      { index: 2, label: "T2", distanceStart: 1000, distanceEnd: 1100 },
    ];
    const offsets = (start: number, release: number, last = 1100) => {
      const packets = [0, 790, 800, 990, 1000, 1060, 1100].filter((distance) => distance <= last).map((distance) =>
        pkt({ DistanceTraveled: distance, TimestampMS: distance * 20, Brake: distance >= start && distance < release ? 150 : 0 }));
      return computeCornerMetrics(packets, corners).map(({ brakeOnsetDistanceM }) => brakeOnsetDistanceM);
    };
    expect(offsets(790, 1100)).toEqual([10, null]);
    expect(offsets(800, 1100)).toEqual([0, null]);
    expect(offsets(990, 1000)).toEqual([-190, null]);
    expect(offsets(1000, 1100)).toEqual([null, 0]);
    expect(offsets(1000, 1100, 1000)).toEqual([null, 0]);
  });

  test("does not infer an onset when recording starts under braking", () => {
    const packets = [
      pkt({ DistanceTraveled: 0, TimestampMS: 0, Brake: 100 }),
      pkt({ DistanceTraveled: 100, TimestampMS: 2_000, Brake: 100 }),
      pkt({ DistanceTraveled: 101, TimestampMS: 2_017, Brake: 0 }),
      pkt({ DistanceTraveled: 102, TimestampMS: 2_034, Brake: 100 }),
    ];
    expect(computeCornerMetrics(packets, [corner])[0].brakeOnsetDistanceM).toBeNull();
  });

  test("reports missing brake onset as null, not a measured zero", () => {
    const packets = speedPackets().map((packet) => ({ ...packet, Brake: 0 }));
    const [m] = computeCornerMetrics(packets, [corner]);
    expect(m.brakeOnsetDistanceM).toBeNull();
    expect(buildCornerData(packets, [corner])).toContain("unknown");
  });

  test("reports a measured zero when braking begins at corner entry", () => {
    const packets = speedPackets().map((packet) => ({
      ...packet,
      Brake: packet.DistanceTraveled >= 100 && packet.DistanceTraveled <= 120 ? 100 : 0,
    }));
    const [m] = computeCornerMetrics(packets, [corner]);
    expect(m.brakeOnsetDistanceM).toBe(0);
  });

  test("reports throttle-on distance from the first hard-throttle packet", () => {
    // Accel first exceeds 0.5 at distance 160 -> 60m into the corner
    const [m] = computeCornerMetrics(speedPackets(), [corner]);
    expect(m.throttleOnDist).toBeCloseTo(60, 5);
  });

  test("lap-distance origin shift preserves corner, braking, and throttle metrics", () => {
    const base = computeCornerMetrics(speedPackets(), [corner])[0];
    const origin = 3520.2021484375;
    const shifted = computeCornerMetrics(
      speedPackets().map((packet) => ({
        ...packet,
        DistanceTraveled: packet.DistanceTraveled + origin,
      })),
      [corner],
    )[0];
    expect(shifted).toEqual(base);
    expect(shifted.entrySpeed).toBeCloseTo(50 * 2.237, 3);
    expect(shifted.minSpeed).toBeCloseTo(20 * 2.237, 3);
    expect(shifted.exitSpeed).toBeCloseTo(45 * 2.237, 3);
    expect(shifted.brakeOnsetDistanceM).toBeCloseTo(40, 5);
    expect(shifted.throttleOnDist).toBeCloseTo(60, 5);
  });

  test("derives time-in-corner from packet count at 60Hz", () => {
    // 6 packets in range -> 0.1s
    const [m] = computeCornerMetrics(speedPackets(), [corner]);
    expect(m.timeInCorner).toBeCloseTo(6 / 60, 5);
  });

  test("classifies balance as understeer when front slip dominates", () => {
    const [m] = computeCornerMetrics(speedPackets(), [corner]);
    expect(m.balance).toBe("understeer");
  });

  test("classifies balance as oversteer / neutral from slip ratio", () => {
    const base = { index: 1, label: "C", distanceStart: 0, distanceEnd: 100 } satisfies CornerDef;
    const over = [
      pkt({ DistanceTraveled: 10, VelocityX: 30, TireSlipAngleFL: 2, TireSlipAngleFR: 2, TireSlipAngleRL: 10, TireSlipAngleRR: 10 }),
      pkt({ DistanceTraveled: 50, VelocityX: 30, TireSlipAngleFL: 2, TireSlipAngleFR: 2, TireSlipAngleRL: 10, TireSlipAngleRR: 10 }),
    ];
    const neutral = [
      pkt({ DistanceTraveled: 10, VelocityX: 30, TireSlipAngleFL: 5, TireSlipAngleFR: 5, TireSlipAngleRL: 5, TireSlipAngleRR: 5 }),
      pkt({ DistanceTraveled: 50, VelocityX: 30, TireSlipAngleFL: 5, TireSlipAngleFR: 5, TireSlipAngleRL: 5, TireSlipAngleRR: 5 }),
    ];
    expect(computeCornerMetrics(over, [base])[0].balance).toBe("oversteer");
    expect(computeCornerMetrics(neutral, [base])[0].balance).toBe("neutral");
  });
});
