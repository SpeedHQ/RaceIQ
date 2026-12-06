import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

/**
 * Apply adapter-specific runtime normalization to one packet in one pass.
 */
export function normalizeTelemetryPacket(
  packet: TelemetryPacket,
  standardXyz: boolean,
  suspensionRange?: SuspensionTravelRangeMm,
): void {
  // Native ACC X/Z matches its track geometry; physics heading turns toward negative X.
  if (packet.gameId === "acc") packet.Yaw = -packet.Yaw;
  if (standardXyz) {
    packet.PositionX = -packet.PositionX;
    packet.VelocityX = -packet.VelocityX;
    packet.AccelerationX = -packet.AccelerationX;
  }
  fillNormSuspension(packet, suspensionRange);
}

/**
 * Compute normalized suspension travel when a source only supplies absolute
 * spring travel. The adapter owns the appropriate millimeter range.
 */
const DEFAULT_SUSPENSION_RANGE_MM = { min: 20, max: 80 };

export interface SuspensionTravelRangeMm {
  min: number;
  max: number;
  /** Native travel grows as the wheel extends; normalization flips it so 1 means compressed. */
  extensionPositive?: true;
}

function normalizeSuspensionTravel(value: number, min: number, span: number, extensionPositive: boolean): number {
  const travel = Math.max(0, Math.min(1, (value * 1000 - min) / span));
  return extensionPositive ? 1 - travel : travel;
}

export function fillNormSuspension(
  packet: TelemetryPacket,
  range: SuspensionTravelRangeMm = DEFAULT_SUSPENSION_RANGE_MM,
): void {
  if (packet.NormSuspensionTravelFL !== 0 || packet.SuspensionTravelMFL <= 0) return;
  const { min, max } = range;
  const extensionPositive = range.extensionPositive === true;
  const span = max - min;
  packet.NormSuspensionTravelFL = normalizeSuspensionTravel(
    packet.SuspensionTravelMFL,
    min,
    span,
    extensionPositive,
  );
  packet.NormSuspensionTravelFR = normalizeSuspensionTravel(
    packet.SuspensionTravelMFR,
    min,
    span,
    extensionPositive,
  );
  packet.NormSuspensionTravelRL = normalizeSuspensionTravel(
    packet.SuspensionTravelMRL,
    min,
    span,
    extensionPositive,
  );
  packet.NormSuspensionTravelRR = normalizeSuspensionTravel(
    packet.SuspensionTravelMRR,
    min,
    span,
    extensionPositive,
  );
}
