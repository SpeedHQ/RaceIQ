import { describe, expect, test } from "bun:test";
import { envelopeInsufficiency, fitGripEnvelope, type GripBin, type GripLapInput } from "@raceiq/analysis-core/racing/analysis/laps/grip-envelope";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

const DEG = Math.PI / 180;

function packet(index: number, overrides: Partial<TelemetryPacket> = {}): TelemetryPacket {
  return {
    TimestampMS: index * 20,
    Speed: 32,
    Accel: 0,
    Brake: 0,
    HandBrake: 0,
    Steer: 0,
    AccelerationX: 0,
    AccelerationZ: 0,
    AngularVelocityY: 0,
    WheelRotationSpeedFL: 97,
    WheelRotationSpeedFR: 97,
    WheelRotationSpeedRL: 97,
    WheelRotationSpeedRR: 97,
    TireSlipAngleFL: 0,
    TireSlipAngleFR: 0,
    TireSlipAngleRL: 0,
    TireSlipAngleRR: 0,
    TireCombinedSlipFL: 0,
    TireCombinedSlipFR: 0,
    TireCombinedSlipRL: 0,
    TireCombinedSlipRR: 0,
    ...overrides,
  } as TelemetryPacket;
}

function slipAngles(value: number): Partial<TelemetryPacket> {
  return { TireSlipAngleFL: value, TireSlipAngleFR: value, TireSlipAngleRL: value, TireSlipAngleRR: value };
}

function lap(packets: TelemetryPacket[]): GripLapInput {
  return { packets };
}

function middleBin(bins: readonly GripBin[]) {
  const bin = bins.find((b) => b.speed === 32.5);
  if (!bin) throw new Error("no bin at 32.5 m/s");
  return bin;
}

describe("fitGripEnvelope", () => {
  test("finds the knee of lateral acceleration against slip angle and saturates above it", () => {
    const packets = Array.from({ length: 1000 }, (_, i) => {
      const slipDegrees = (i % 100) * 0.1;
      const lateral = 20 * (1 - Math.exp(-slipDegrees / 2));
      return packet(i, { ...slipAngles(slipDegrees * DEG), AccelerationX: lateral });
    });
    const envelope = fitGripEnvelope([lap(packets)], "acc");
    expect(envelope.lateralSlipKnee).toBeGreaterThanOrEqual(5);
    expect(envelope.lateralSlipKnee).toBeLessThanOrEqual(7);
    const bin = middleBin(envelope.bins);
    expect(bin.lateralSource).toBe("saturated");
    expect(bin.lateral).toBeGreaterThan(18.5);
  });

  test("treats a normalized slip ratio of 1 or more as saturated", () => {
    const packets = Array.from({ length: 600 }, (_, i) => {
      const saturated = i % 2 === 0;
      return packet(i, { ...slipAngles(saturated ? 1.2 : 0.4), AccelerationX: saturated ? 14 : 9 });
    });
    const envelope = fitGripEnvelope([lap(packets)], "fm-2023");
    const bin = middleBin(envelope.bins);
    expect(envelope.lateralSlipKnee).toBeUndefined();
    expect(bin.lateralSource).toBe("saturated");
    expect(bin.lateral).toBeCloseTo(14, 5);
  });

  test("rejects single-frame acceleration spikes", () => {
    const packets = Array.from({ length: 12 }, (_, i) => packet(i, { AccelerationX: i === 3 || i === 8 ? 38 : 10 }));
    const bin = middleBin(fitGripEnvelope([lap(packets)], "acc").bins);
    expect(bin.lateral).toBeCloseTo(10, 5);
  });

  test("ignores excluded frames", () => {
    const packets = Array.from({ length: 40 }, (_, i) => packet(i, { AccelerationX: i < 20 ? 10 : 25 }));
    const exclude = new Uint8Array(40).fill(0, 0, 20).fill(1, 20);
    const bin = middleBin(fitGripEnvelope([{ packets, exclude }], "acc").bins);
    expect(bin.samples).toBe(20);
    expect(bin.lateral).toBeCloseTo(10, 5);
  });
});

describe("envelopeInsufficiency", () => {
  test("braking-only data has no saturated lateral bin", () => {
    const packets = Array.from({ length: 60 }, (_, i) => packet(i, { Brake: 255, AccelerationZ: -22 }));
    const envelope = fitGripEnvelope([lap(packets)], "acc");
    expect(middleBin(envelope.bins).brakingSource).toBe("saturated");
    expect(envelopeInsufficiency(envelope)).toBe("no-saturated-lateral");
  });

  test("reports braking before drive and null once all are present", () => {
    const cornering = Array.from({ length: 60 }, (_, i) => packet(i, { AccelerationX: 20, TireCombinedSlipFL: 1.1 }));
    const lateralOnly = fitGripEnvelope([lap(cornering)], "acc");
    expect(envelopeInsufficiency(lateralOnly)).toBe("no-saturated-braking");

    const braking = Array.from({ length: 60 }, (_, i) => packet(i, { Brake: 255, AccelerationZ: -22 }));
    expect(envelopeInsufficiency(fitGripEnvelope([lap([...cornering, ...braking])], "acc"))).toBe("no-drive");

    const driving = Array.from({ length: 60 }, (_, i) => packet(i, { Accel: 255, AccelerationZ: 6 }));
    expect(envelopeInsufficiency(fitGripEnvelope([lap([...cornering, ...braking, ...driving])], "acc"))).toBeNull();
  });
});
