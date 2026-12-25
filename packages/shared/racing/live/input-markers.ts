import { isSemanticMappedForGame } from "../../telemetry/catalog/query";

export const DEFAULT_MARKER_REFERENCES = ["last", "session-best", "all-time-best", "racing-line"] as const;
export const INPUT_MARKER_REFERENCES = [...DEFAULT_MARKER_REFERENCES, "next-step", "fastest-local", "pinned"] as const;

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
 * `racing-line`: cached personal racing line for this game, track and car; distances are along that line.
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
  /** Absent for the racing line, which models no pedal pressure. */
  peakBrake?: number;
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
}

export interface InputMarkerReferenceState {
  lapTimeS: number;
  nextBrake: UpcomingMarker<BrakeMarker> | null;
  nextThrottle: UpcomingMarker<ThrottleMarker> | null;
  lastBrake: MarkerResult | null;
  lastThrottle: MarkerResult | null;
  /** Last racing-line corner the car left on this lap; always null for lap references, reset on each new lap. */
  lastSegment: SegmentResult | null;
}

/**
 * One racing-line corner target, live against the line. The segment runs from the line's brake point to its
 * full-throttle point; the result appears once the car leaves the corner window.
 */
export interface SegmentResult {
  cornerIndex: number;
  segmentKey: string | null;
  /** Track segment name for `segmentKey`, else `T<cornerIndex>`. */
  label: string;
  /** Live time from the line's brake point to its full-throttle point. */
  timeS: number;
  /** Live minus line over the same range; negative = time gained. */
  deltaTimeS: number;
  /** Live brake onset minus line brake point; positive = braked later. Null when the car did not brake. */
  brakeDeltaM: number | null;
  /** Live distance from brake onset to brake release. Null when the car did not brake. */
  brakeDistanceM: number | null;
  /** Live braking distance minus the line's (brake point to apex); positive = braked over a longer distance. */
  deltaBrakeDistanceM: number | null;
}

export interface LiveInputMarkers {
  /** False when the game's catalog maps no lap distance, brake or throttle channel; widgets then show unsupported. */
  available: boolean;
  /** Null while that reference lap does not exist yet. */
  references: Record<InputMarkerReference, InputMarkerReferenceState | null>;
  /** Session-scoped markers keyed by requested lap; every viewer selects its own ID. */
  pinnedReferences?: Readonly<Record<number, InputMarkerReferenceState>>;
  /** True when the active game can identify this session as practice or time trial. */
  practiceReferencesAvailable?: boolean;
}
