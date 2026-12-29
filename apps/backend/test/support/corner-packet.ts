import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

export const packet = (distance: number): TelemetryPacket => ({ DistanceTraveled: distance }) as TelemetryPacket;
