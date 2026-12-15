import { isSemanticMappedForGame } from "../../telemetry/catalog/query";

export const INPUT_MARKER_REFERENCES = ["last", "session-best", "all-time-best"] as const;

/** A marker widget needs one mapped id from every group: the pedal channel and a lap-position channel. */
export const BRAKE_MARKER_SEMANTICS = [["inputs.brake"], ["timing.distance-traveled"]] as const;
export const THROTTLE_MARKER_SEMANTICS = [["inputs.accel", "inputs.throttle-raw"], ["timing.distance-traveled"]] as const;

export function areSemanticGroupsMappedForGame(groups: readonly (readonly string[])[], gameId: string): boolean {
  return groups.every((group) => group.some((id) => isSemanticMappedForGame(id, gameId)));
}

/** Declared capability, not observed input: a lap without braking still has a brake channel. */
export function inputMarkersSupported(gameId: string): boolean {
  return areSemanticGroupsMappedForGame(BRAKE_MARKER_SEMANTICS, gameId) && areSemanticGroupsMappedForGame(THROTTLE_MARKER_SEMANTICS, gameId);
}

/**
 * `last`: last completed lap of this session.
 * `session-best`: fastest valid pace lap of this session.
 * `all-time-best`: fastest valid pace lap stored for this game, track and car.
 */
export type InputMarkerReference = (typeof INPUT_MARKER_REFERENCES)[number];

export const DEFAULT_INPUT_MARKER_REFERENCE: InputMarkerReference = "last";

export function isInputMarkerReference(value: unknown): value is InputMarkerReference {
  return typeof value === "string" && (INPUT_MARKER_REFERENCES as readonly string[]).includes(value);
}

/** Where the reference lap started braking for one corner. Speeds in m/s, brake as a 0..1 fraction. */
export interface BrakeMarker {
  lapDistanceM: number;
  entrySpeedMps: number;
  peakBrake: number;
  minSpeedMps: number;
}

/** Where the reference lap picked the throttle back up after one braking zone. */
export interface ThrottleMarker {
  lapDistanceM: number;
  pickupSpeedMps: number;
  minSpeedMps: number;
}

export interface UpcomingMarker<T> {
  /** Distance along the lap from the car to the marker, always >= 0; wraps past the line. */
  distanceToM: number;
  marker: T;
}

/** The live lap against the reference at the marker just passed. Positive `deltaM` = later than the reference. */
export interface MarkerResult {
  deltaM: number;
  deltaSpeedMps: number;
}

export interface InputMarkerReferenceState {
  lapTimeS: number;
  nextBrake: UpcomingMarker<BrakeMarker> | null;
  nextThrottle: UpcomingMarker<ThrottleMarker> | null;
  lastBrake: MarkerResult | null;
  lastThrottle: MarkerResult | null;
}

export interface LiveInputMarkers {
  /** False when the game's catalog maps no lap distance, brake or throttle channel; widgets then show unsupported. */
  available: boolean;
  /** Null while that reference lap does not exist yet. */
  references: Record<InputMarkerReference, InputMarkerReferenceState | null>;
}
