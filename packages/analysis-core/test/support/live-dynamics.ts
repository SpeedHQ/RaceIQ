import { LIVE_DYNAMICS_SEMANTIC_IDS, type LiveDynamicsLap } from "@raceiq/analysis-core/racing/analysis/live-dynamics";
import type { SemanticMetricFrame } from "@raceiq/analysis-core/racing/analysis/metric-values";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

export const FRAME_MS = 20;

type Wheels = [number, number, number, number];

export interface TestFrame {
  fraction: number | null;
  count: number;
  brake?: number;
  throttle?: number;
  lateralG?: number;
  /** Added to the yaw rate the cornering path demands. */
  extraYaw?: number;
  slipAngles?: Wheels;
  rotation?: Wheels;
  packet?: (index: number) => Partial<TelemetryPacket>;
}

const SPEED = 30;

function wheels(prefix: string, [fl, fr, rl, rr]: Wheels): Record<string, number> {
  return { [`${prefix}FL`]: fl, [`${prefix}FR`]: fr, [`${prefix}RL`]: rl, [`${prefix}RR`]: rr };
}

export function testPacket(frame: Omit<TestFrame, "fraction" | "count">, timestampMs = 0, index = 0): TelemetryPacket {
  const lateralG = frame.lateralG ?? 1;
  return {
    TimestampMS: timestampMs,
    Speed: SPEED,
    Steer: 20,
    Brake: frame.brake ?? 0,
    Accel: frame.throttle ?? 0,
    AccelerationX: -lateralG * 9.81,
    AccelerationZ: 4.905,
    AngularVelocityY: (Math.abs(lateralG) * 9.81) / SPEED + (frame.extraYaw ?? 0),
    ...wheels("WheelRotationSpeed", frame.rotation ?? [90, 90, 90, 90]),
    ...wheels("TireSlipAngle", frame.slipAngles ?? [0.05, 0.05, 0.05, 0.05]),
    ...wheels("TireSlipRatio", [0.01, 0.01, 0.02, 0.02]),
    ...wheels("TireCombinedSlip", [0.4, 0.5, 0.6, 0.7]),
    ...wheels("NormSuspensionTravel", [0.6, 0.5, 0.4, 0.3]),
    ...wheels("SuspensionTravelM", [0.05, 0.05, 0.05, 0.05]),
    ...wheels("WheelOnRumbleStrip", [0, 0, 0, 0]),
    ...frame.packet?.(index),
  } as unknown as TelemetryPacket;
}

export function testLap(lap: number, frames: readonly TestFrame[], options: { startMs?: number; valid?: boolean; complete?: boolean } = {}): LiveDynamicsLap {
  const packets: TelemetryPacket[] = [];
  const lapFractions: (number | null)[] = [];
  for (const frame of frames) {
    for (let i = 0; i < frame.count; i++) {
      packets.push(testPacket(frame, (options.startMs ?? 0) + packets.length * FRAME_MS, i));
      lapFractions.push(frame.fraction);
    }
  }
  return { lap, valid: options.valid ?? true, complete: options.complete ?? true, packets, lapFractions };
}

export function readTestFrame(packet: TelemetryPacket, missing: readonly (typeof LIVE_DYNAMICS_SEMANTIC_IDS)[number][] = []): SemanticMetricFrame {
  const angles = [packet.TireSlipAngleFL, packet.TireSlipAngleFR, packet.TireSlipAngleRL, packet.TireSlipAngleRR];
  const values: Record<string, unknown> = {
    "motion.speed": packet.Speed,
    "motion.acceleration-x": packet.AccelerationX,
    "motion.acceleration-z": packet.AccelerationZ,
    "motion.angular-velocity-y": packet.AngularVelocityY,
    "inputs.steer": packet.Steer,
    "tires.wheel-rotation-speed": [packet.WheelRotationSpeedFL, packet.WheelRotationSpeedFR, packet.WheelRotationSpeedRL, packet.WheelRotationSpeedRR],
    "tires.tire-slip-ratio": [packet.TireSlipRatioFL, packet.TireSlipRatioFR, packet.TireSlipRatioRL, packet.TireSlipRatioRR],
    "tires.tire-slip-angle": angles,
    "tires.normalized-tire-slip-angle": angles,
    "tires.tire-combined-slip": [packet.TireCombinedSlipFL, packet.TireCombinedSlipFR, packet.TireCombinedSlipRL, packet.TireCombinedSlipRR],
    "suspension.norm-suspension-travel": [packet.NormSuspensionTravelFL, packet.NormSuspensionTravelFR, packet.NormSuspensionTravelRL, packet.NormSuspensionTravelRR],
  };
  const states: Record<string, string> = {};
  for (const id of LIVE_DYNAMICS_SEMANTIC_IDS) states[id] = "ok";
  for (const id of missing) {
    values[id] = null;
    states[id] = "missing";
  }
  return { values, states };
}
