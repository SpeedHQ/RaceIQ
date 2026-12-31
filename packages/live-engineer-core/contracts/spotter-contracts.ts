
export type SpotterStateV1 =
  | "clear"
  | "car-left"
  | "car-right"
  | "still-there"
  | "three-wide-left"
  | "three-wide-right"
  | "clear-left"
  | "clear-right";

export interface SpotterOpponentPoseV1 {
  id: string;
  x: number;
  z: number;
  speedMps?: number;
}

export interface SpotterFrameV1 {
  sessionId: string;
  timelineEpoch: number;
  sourceSequence: number;
  sessionTimeMs: number;
  player: { x: number; z: number; rotationRad: number; speedMps: number; widthM: number; lengthM: number };
  opponents: readonly SpotterOpponentPoseV1[];
  formationLap?: boolean;
  pitContext?: boolean;
  cautionContext?: boolean;
}

export interface SpotterEventV1 {
  state: Exclude<SpotterStateV1, "clear">;
  side: "left" | "right";
  overlapCount: number;
  sourceSequence: number;
  sessionTimeMs: number;
  opponentIds: readonly string[];
}

export interface SpotterRenderParametersV1 {
  state: SpotterStateV1;
  side?: "left" | "right";
  overlapCount: number;
}

export const SPOTTER_STATES: readonly SpotterStateV1[] = ["clear", "car-left", "car-right", "still-there", "three-wide-left", "three-wide-right", "clear-left", "clear-right"];

export function isSpotterStateV1(value: unknown): value is SpotterStateV1 { return typeof value === "string" && SPOTTER_STATES.includes(value as SpotterStateV1); }
export function isSpotterRenderParametersV1(value: unknown): value is SpotterRenderParametersV1 {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return isSpotterStateV1(v.state) && (v.side === undefined || v.side === "left" || v.side === "right") && typeof v.overlapCount === "number" && Number.isInteger(v.overlapCount) && v.overlapCount >= 0;
}

/** One proximity beep, sent the moment the server's beep clock fires. */
export interface ProximityBeepMessageV1 {
  type: "proximity-beep";
  /** Stereo position: -1 hard left, 1 hard right. */
  pan: number;
  volume: number;
}
export function isProximityBeepMessageV1(value: unknown): value is ProximityBeepMessageV1 {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return v.type === "proximity-beep" && typeof v.pan === "number" && v.pan >= -1 && v.pan <= 1 && typeof v.volume === "number" && v.volume >= 0 && v.volume <= 1;
}
