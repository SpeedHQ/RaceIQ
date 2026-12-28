import {
  DEFAULT_INPUT_MARKER_REFERENCE,
  isInputMarkerReference,
  type InputMarkerReference,
  type InputMarkerReferenceState,
} from "@raceiq/shared/racing/live/input-markers";
import type { LiveTelemetryFrameMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { isFiniteNumber } from "./timing-common";
import { m } from "@raceiq/client-platform/messages";

export type MarkerKind = "brake" | "throttle";
export type MarkerTone = "good" | "bad" | "neutral";
type OverlayUnit = "metric" | "imperial";

/** Distance to the next marker at which the countdown cue appears. */
const MARKER_COUNTDOWN_M = 300;

const MPS_TO_KMH = 3.6;
const MPS_TO_MPH = 2.2369362920544;
const M_TO_FT = 3.280839895;

interface MarkerNext {
  /** Identifies the reference marker; changes when the car passes it and the next one takes over. */
  markerLapDistanceM: number;
  distanceM: number;
  speedMps: number;
  minSpeedMps: number;
  /** 0..1; only brake markers carry it. */
  peakBrake: number | undefined;
}

export interface SegmentOutcome {
  label: string;
  timeS: number;
  deltaTimeS: number;
  brakeDeltaM: number | null;
  brakeDistanceM: number | null;
  deltaBrakeDistanceM: number | null;
  tone: MarkerTone;
}

export interface MarkerOutcome {
  deltaM: number;
}

export type MarkerProjection =
  | { state: "waiting" | "unsupported" }
  | {
    state: "live";
    kind: MarkerKind;
    next: MarkerNext | undefined;
    countdown: boolean;
    /** 0 at the countdown threshold, 1 at the marker. */
    countdownFraction: number;
    result: MarkerOutcome | undefined;
    segment: SegmentOutcome | undefined;
  };

export function parseInputMarkerReference(value: unknown): InputMarkerReference {
  return isInputMarkerReference(value) ? value : DEFAULT_INPUT_MARKER_REFERENCE;
}

export function inputMarkerReferenceLabel(reference: InputMarkerReference): string {
  switch (reference) {
    case "last": return m.overlays_markers_reference_last();
    case "session-best": return m.overlays_markers_reference_session_best();
    case "all-time-best": return m.overlays_markers_reference_all_time_best();
    case "racing-line": return m.overlays_markers_reference_racing_line();
  }
}

function nextOf(kind: MarkerKind, state: InputMarkerReferenceState): MarkerNext | undefined {
  if (kind === "brake") {
    const next = state.nextBrake;
    if (!next || !isFiniteNumber(next.distanceToM)) return undefined;
    return { markerLapDistanceM: next.marker.lapDistanceM, distanceM: next.distanceToM, speedMps: next.marker.entrySpeedMps, minSpeedMps: next.marker.minSpeedMps, peakBrake: next.marker.peakBrake };
  }
  const next = state.nextThrottle;
  if (!next || !isFiniteNumber(next.distanceToM)) return undefined;
  return { markerLapDistanceM: next.marker.lapDistanceM, distanceM: next.distanceToM, speedMps: next.marker.pickupSpeedMps, minSpeedMps: next.marker.minSpeedMps, peakBrake: undefined };
}

export function projectInputMarkers(frame: LiveTelemetryFrameMessageV1, kind: MarkerKind, reference: InputMarkerReference): MarkerProjection {
  const markers = frame.context.inputMarkers;
  if (!markers) return { state: "waiting" };
  if (!markers.available) return { state: "unsupported" };
  const state = markers.references[reference];
  if (!state) return { state: "waiting" };
  const next = nextOf(kind, state);
  const lastResult = kind === "brake" ? state.lastBrake : state.lastThrottle;
  const segmentResult = kind === "brake" ? state.lastSegment : null;
  const segment: SegmentOutcome | undefined = segmentResult
    ? {
      label: segmentResult.label,
      timeS: segmentResult.timeS,
      deltaTimeS: segmentResult.deltaTimeS,
      brakeDeltaM: segmentResult.brakeDeltaM,
      brakeDistanceM: segmentResult.brakeDistanceM,
      deltaBrakeDistanceM: segmentResult.deltaBrakeDistanceM,
      tone: segmentResult.deltaTimeS < 0 ? "good" : segmentResult.deltaTimeS > 0 ? "bad" : "neutral",
    }
    : undefined;
  const countdown = next !== undefined && next.distanceM <= MARKER_COUNTDOWN_M;
  return {
    state: "live",
    kind,
    next,
    countdown,
    countdownFraction: next === undefined ? 0 : Math.max(0, Math.min(1, next.distanceM / MARKER_COUNTDOWN_M)),
    result: lastResult ? { deltaM: lastResult.deltaM } : undefined,
    segment,
  };
}

export function formatMarkerDistance(meters: number, unit: OverlayUnit): string {
  return unit === "imperial" ? `${Math.round(meters * M_TO_FT)} ft` : `${Math.round(meters)} m`;
}

export function formatSegmentTime(seconds: number): string {
  return `${seconds.toFixed(2)} s`;
}

export function formatSegmentDelta(seconds: number): string {
  return `${seconds > 0 ? "+" : seconds < 0 ? "−" : "±"}${Math.abs(seconds).toFixed(2)} s`;
}

export function formatSignedMarkerDistance(meters: number, unit: OverlayUnit): string {
  const value = unit === "imperial" ? Math.round(meters * M_TO_FT) : Math.round(meters);
  return `${value > 0 ? "+" : value < 0 ? "−" : "±"}${Math.abs(value)} ${unit === "imperial" ? "ft" : "m"}`;
}

export function formatMarkerSpeed(metersPerSecond: number, unit: OverlayUnit): string {
  return unit === "imperial" ? `${Math.round(metersPerSecond * MPS_TO_MPH)} mph` : `${Math.round(metersPerSecond * MPS_TO_KMH)} km/h`;
}
