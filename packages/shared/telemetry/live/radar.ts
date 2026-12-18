export const RADAR_RANGE_M = 20;
export const RADAR_MAX_CARS = 16;

export type RadarSideCount = 0 | 1 | 2;

export interface LiveRadarCar {
  /** Stable per-session competitor id (game car index as string). */
  id: string;
  /** Metres along the player's travel direction; positive = ahead. */
  forwardM: number;
  /** Metres across the player's travel direction; positive = right. */
  rightM: number;
  /** Opponent heading relative to the player's, radians, positive = clockwise; null when the game reports no competitor yaw. */
  headingRad: number | null;
  alongside: "none" | "near" | "close";
}

export interface LiveRadarData {
  version: 1;
  /** "native-side": the game reports only side occupancy (iRacing CarLeftRight), so `cars` is empty. */
  source: "positions" | "native-side";
  state: "live" | "waiting";
  rangeM: number;
  player: { lengthM: number; widthM: number };
  /** Nearest first, within `rangeM` on both axes, at most RADAR_MAX_CARS. */
  cars: readonly LiveRadarCar[];
  left: RadarSideCount;
  right: RadarSideCount;
}
