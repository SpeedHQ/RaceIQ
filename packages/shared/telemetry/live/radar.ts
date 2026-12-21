export const RADAR_RANGE_M = 20;
export const RADAR_MAX_CARS = 16;
export const RADAR_SENSITIVITY_MIN = 0.5;
export const RADAR_SENSITIVITY_MAX = 1.5;
export const DEFAULT_RADAR_SENSITIVITY = 0.9;
export const RADAR_MAX_RANGE_M = RADAR_RANGE_M * RADAR_SENSITIVITY_MAX;

/** Bumper-to-bumper gap behind or beside the player where the slowest proximity beep starts, at full speed and 100% sensitivity. */
export const BEEP_FAR_M = 15;
/** Ahead, the same cadence is reached at this shorter gap: cars in front are already in view. */
export const BEEP_AHEAD_FAR_M = 4;
/** Gap at or below which the proximity beep reaches its fastest cadence. */
export const BEEP_NEAR_M = 0.5;
export const BEEP_STATIONARY_FAR_M = 6;
export const BEEP_FULL_RANGE_SPEED_MPS = 15;
export const BEEP_MAX_FREQUENCY_HZ_MIN = 4;
export const BEEP_MAX_FREQUENCY_HZ_MAX = 20;
export const DEFAULT_BEEP_MAX_FREQUENCY_HZ = 14;

/** Slowest-beep gap for the player's speed; shrinks toward standstill so parked or crawling traffic stays quiet. */
export function beepFarM(speedMps: number, sensitivity = DEFAULT_RADAR_SENSITIVITY): number {
  const t = Math.min(1, Math.max(0, Math.abs(speedMps) / BEEP_FULL_RANGE_SPEED_MPS));
  return (BEEP_STATIONARY_FAR_M + t * (BEEP_FAR_M - BEEP_STATIONARY_FAR_M)) * sensitivity;
}

export function radarRangeM(sensitivity = DEFAULT_RADAR_SENSITIVITY): number {
  return RADAR_RANGE_M * sensitivity;
}

/** Body-to-body gap between the player and a same-sized car, with gaps ahead stretched so they share the behind scale. */
export function beepGapM(car: Pick<LiveRadarCar, "forwardM" | "rightM">, player: LiveRadarData["player"]): number {
  const forwardGap = Math.max(0, Math.abs(car.forwardM) - player.lengthM) * (car.forwardM > 0 ? BEEP_FAR_M / BEEP_AHEAD_FAR_M : 1);
  return Math.hypot(forwardGap, Math.max(0, Math.abs(car.rightM) - player.widthM));
}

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
  /** Current slowest-beep gap (see `beepFarM`), already scaled for the player's speed. */
  beepFarM: number;
  /** Nearest first, within `rangeM` on both axes, at most RADAR_MAX_CARS. */
  cars: readonly LiveRadarCar[];
  left: RadarSideCount;
  right: RadarSideCount;
}
