import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { TelemetryModel } from "@raceiq/shared/games/types";

export type TireTemperaturePacketUnit = TelemetryModel["tireTemperature"]["packetUnit"];
export type Wheel = "FL" | "FR" | "RL" | "RR";
type TireTemperatureFields = Record<Wheel, keyof TelemetryPacket>;

export const WHEELS: readonly Wheel[] = ["FL", "FR", "RL", "RR"];
export const PRIMARY_TEMPERATURE_FIELDS: TireTemperatureFields = {
  FL: "TireTempFL",
  FR: "TireTempFR",
  RL: "TireTempRL",
  RR: "TireTempRR",
};
export const CORE_TEMPERATURE_FIELDS: TireTemperatureFields = {
  FL: "TireCarcassTempFL",
  FR: "TireCarcassTempFR",
  RL: "TireCarcassTempRL",
  RR: "TireCarcassTempRR",
};
export const PRESSURE_FIELDS = ["TirePressureFrontLeft", "TirePressureFrontRight", "TirePressureRearLeft", "TirePressureRearRight"] as const;
export const WEAR_FIELDS = ["TireWearFL", "TireWearFR", "TireWearRL", "TireWearRR"] as const;

export function temperatureValue(packet: TelemetryPacket, field: keyof TelemetryPacket): number | undefined {
  const value = packet[field];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function temperatureScale(packetUnit: TireTemperaturePacketUnit): { factor: number; unit: string } {
  return packetUnit === "fahrenheit" ? { factor: 1.8, unit: "°F" } : { factor: 1, unit: "°C" };
}

export function celsius(value: number, packetUnit: TireTemperaturePacketUnit): number {
  return packetUnit === "fahrenheit" ? (value - 32) / 1.8 : value;
}

export function isPressure(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value) && value > 0;
}
