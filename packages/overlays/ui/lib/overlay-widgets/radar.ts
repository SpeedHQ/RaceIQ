import type { LiveTelemetryFrameMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { LiveRiskLevel } from "@raceiq/shared/telemetry/live/gap-trend";
import { BEEP_AHEAD_FAR_M, BEEP_FAR_M, type RadarSideCount } from "@raceiq/shared/telemetry/live/radar";
import { carRiskLevel } from "./risk";

export type RadarTone = "player" | "neutral" | "caution" | "critical";

export interface RadarDrawableCar {
  id: string;
  /** Screen x in metres from centre; positive = right. */
  x: number;
  /** Screen y in metres from centre; positive = down, so cars ahead have negative y. */
  y: number;
  rotationDeg: number;
  tone: RadarTone;
  /** Driver risk by competitor id; null when the source does not grade risk. */
  risk: LiveRiskLevel | null;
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
    beepFarM: number;
    cars: readonly RadarDrawableCar[];
    left: RadarSideCount;
    right: RadarSideCount;
  };

/**
 * Line an opponent's body crosses when its gap to the player's body equals `gapM`, matching the
 * proximity beeper's distance: the player's footprint grown by `gapM` beside and behind, less in front.
 */
export function beepZonePath(gapM: number, lengthM: number, widthM: number): string {
  const ahead = gapM * BEEP_AHEAD_FAR_M / BEEP_FAR_M;
  const halfL = lengthM / 2;
  const halfW = widthM / 2;
  return [
    `M ${-halfW} ${-(halfL + ahead)} H ${halfW}`,
    `A ${gapM} ${ahead} 0 0 1 ${halfW + gapM} ${-halfL} V ${halfL}`,
    `A ${gapM} ${gapM} 0 0 1 ${halfW} ${halfL + gapM} H ${-halfW}`,
    `A ${gapM} ${gapM} 0 0 1 ${-(halfW + gapM)} ${halfL} V ${-halfL}`,
    `A ${gapM} ${ahead} 0 0 1 ${-halfW} ${-(halfL + ahead)} Z`,
  ].join(" ");
}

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
    beepFarM: radar.beepFarM,
    cars: radar.cars.map((car) => ({
      id: car.id,
      x: car.rightM,
      y: -car.forwardM,
      rotationDeg: car.headingRad === null ? 0 : (car.headingRad * 180) / Math.PI,
      tone: ALONGSIDE_TONE[car.alongside],
      risk: carRiskLevel(frame.context.gapTrend, car.id),
    })),
    left: radar.left,
    right: radar.right,
  };
}
