import {
  DEFAULT_INPUT_MARKER_REFERENCE,
  isInputMarkerReference,
  type InputMarkerReference,
  type InputMarkerReferenceState,
  type MarkerResult,
} from "@raceiq/shared/racing/live/input-markers";
import type { LiveTelemetryFrameMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { m } from "@/paraglide/messages";
import { isFiniteNumber } from "./timing-common";

export type MarkerKind = "brake" | "throttle";
export type MarkerTone = "good" | "bad" | "neutral";
type OverlayUnit = "metric" | "imperial";

/** Distance to the next marker at which the countdown cue appears. */
export const MARKER_COUNTDOWN_M = 300;

const MPS_TO_KMH = 3.6;
const MPS_TO_MPH = 2.2369362920544;
const M_TO_FT = 3.280839895;

export interface MarkerNext {
  distanceM: number;
  speedMps: number;
  minSpeedMps: number;
  /** 0..1; only brake markers carry it. */
  peakBrake: number | undefined;
}

export interface MarkerOutcome {
  deltaM: number;
  deltaSpeedMps: number;
  tone: MarkerTone;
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
  };

export function parseInputMarkerReference(value: unknown): InputMarkerReference {
  return isInputMarkerReference(value) ? value : DEFAULT_INPUT_MARKER_REFERENCE;
}

export function inputMarkerReferenceLabel(reference: InputMarkerReference): string {
  switch (reference) {
    case "last": return m.overlays_markers_reference_last();
    case "session-best": return m.overlays_markers_reference_session_best();
    case "all-time-best": return m.overlays_markers_reference_all_time_best();
  }
}

/** Braking later or picking up earlier, without losing speed, is good; the exact opposite is bad. */
export function markerTone(kind: MarkerKind, result: MarkerResult): MarkerTone {
  const advantageM = kind === "brake" ? result.deltaM : -result.deltaM;
  if (advantageM >= 0 && result.deltaSpeedMps >= 0) return "good";
  if (advantageM < 0 && result.deltaSpeedMps < 0) return "bad";
  return "neutral";
}

function nextOf(kind: MarkerKind, state: InputMarkerReferenceState): MarkerNext | undefined {
  if (kind === "brake") {
    const next = state.nextBrake;
    if (!next || !isFiniteNumber(next.distanceToM)) return undefined;
    return { distanceM: next.distanceToM, speedMps: next.marker.entrySpeedMps, minSpeedMps: next.marker.minSpeedMps, peakBrake: next.marker.peakBrake };
  }
  const next = state.nextThrottle;
  if (!next || !isFiniteNumber(next.distanceToM)) return undefined;
  return { distanceM: next.distanceToM, speedMps: next.marker.pickupSpeedMps, minSpeedMps: next.marker.minSpeedMps, peakBrake: undefined };
}

export function projectInputMarkers(frame: LiveTelemetryFrameMessageV1, kind: MarkerKind, reference: InputMarkerReference): MarkerProjection {
  const markers = frame.context.inputMarkers;
  if (!markers) return { state: "waiting" };
  if (!markers.available) return { state: "unsupported" };
  const state = markers.references[reference];
  if (!state) return { state: "waiting" };
  const next = nextOf(kind, state);
  const lastResult = kind === "brake" ? state.lastBrake : state.lastThrottle;
  const countdown = next !== undefined && next.distanceM <= MARKER_COUNTDOWN_M;
  return {
    state: "live",
    kind,
    next,
    countdown,
    countdownFraction: next === undefined ? 0 : Math.max(0, Math.min(1, 1 - next.distanceM / MARKER_COUNTDOWN_M)),
    result: lastResult ? { deltaM: lastResult.deltaM, deltaSpeedMps: lastResult.deltaSpeedMps, tone: markerTone(kind, lastResult) } : undefined,
  };
}

export function formatMarkerDistance(meters: number, unit: OverlayUnit): string {
  return unit === "imperial" ? `${Math.round(meters * M_TO_FT)} ft` : `${Math.round(meters)} m`;
}

export function formatMarkerSpeed(metersPerSecond: number, unit: OverlayUnit): string {
  return unit === "imperial" ? `${Math.round(metersPerSecond * MPS_TO_MPH)} mph` : `${Math.round(metersPerSecond * MPS_TO_KMH)} km/h`;
}
