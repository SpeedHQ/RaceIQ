import type { LiveTelemetryFrameMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { RadarSideCount } from "@raceiq/shared/telemetry/live/radar";

export type RadarTone = "player" | "neutral" | "caution" | "critical";

export interface RadarDrawableCar {
  id: string;
  /** Screen x in metres from centre; positive = right. */
  x: number;
  /** Screen y in metres from centre; positive = down, so cars ahead have negative y. */
  y: number;
  rotationDeg: number;
  tone: RadarTone;
}

export type RadarProjection =
  | { state: "unsupported" }
  | { state: "waiting" }
  | {
    state: "live";
    source: "positions" | "native-side";
    rangeM: number;
    lengthM: number;
    widthM: number;
    cars: readonly RadarDrawableCar[];
    left: RadarSideCount;
    right: RadarSideCount;
  };

export const RADAR_RING_RADII_M = [5, 10, 20] as const;

const ALONGSIDE_TONE = { none: "neutral", near: "caution", close: "critical" } as const;

export function projectRadar(frame: LiveTelemetryFrameMessageV1 | null): RadarProjection {
  const radar = frame?.context.radar;
  if (!radar) return { state: "unsupported" };
  if (radar.state === "waiting") return { state: "waiting" };
  return {
    state: "live",
    source: radar.source,
    rangeM: radar.rangeM,
    lengthM: radar.player.lengthM,
    widthM: radar.player.widthM,
    cars: radar.cars.map((car) => ({
      id: car.id,
      x: car.rightM,
      y: -car.forwardM,
      rotationDeg: car.headingRad === null ? 0 : (car.headingRad * 180) / Math.PI,
      tone: ALONGSIDE_TONE[car.alongside],
    })),
    left: radar.left,
    right: radar.right,
  };
}
