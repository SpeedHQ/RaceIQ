import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { parseForzaPacket } from "@raceiq/game-fm-2023/parser";
import { aggregateLapMetrics } from "@raceiq/race-strategy-core/server";
import { StintMetricAccumulator } from "@raceiq/race-strategy-core/server";
import { strategyContext } from "@raceiq/race-strategy-core/server";

export function packet(fuel: number, wear = 0.1, timestamp = 1_000, lapNumber = 1): TelemetryPacket {
  const data = Buffer.alloc(331);
  data.writeInt32LE(1, 0); data.writeUInt32LE(timestamp, 4);
  data.writeInt32LE(642, 212); data.writeInt32LE(800, 220); data.writeInt32LE(5, 327);
  data.writeFloatLE(fuel, 276); data.writeFloatLE(timestamp / 10, 280);
  data.writeFloatLE(timestamp / 1_000, 292); data.writeFloatLE(timestamp / 1_000, 296);
  data.writeUInt16LE(lapNumber, 300);
  for (const offset of [311, 315, 319, 323]) data.writeFloatLE(wear, offset);
  return parseForzaPacket(data)!;
}
export function accumulator(id: number, ordinal: number, driverKey = "contract-driver"): StintMetricAccumulator {
  return new StintMetricAccumulator({ ...strategyContext(packet(0.8)), id: `stint-${id}-${driverKey}-${ordinal}`, sessionId: id, driverKey, ordinal, startedAt: "2025-01-01T00:00:00.000Z" });
}
export function metric(fuel = 0.02, wear = 0.008) {
  return aggregateLapMetrics([packet(0.8), packet(0.8 - fuel, 0.1 + wear, 2_000)], { valid: true, lapTimeSeconds: 60, fuelUnit: "tankFraction", allowContinuousWear: true });
}
