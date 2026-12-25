import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { BrakeMarker, MarkerResult, ThrottleMarker, UpcomingMarker } from "@raceiq/shared/racing/live/input-markers";

export const BRAKE_ARM_THRESHOLD = 0.05;
export const BRAKE_ONSET_THRESHOLD = 0.1;
export const BRAKE_ARM_SECONDS = 1.0;
export const BRAKE_ZONE_END_SECONDS = 0.3;
export const MIN_BRAKE_SPEED_MPS = 30 / 3.6;
export const THROTTLE_PICKUP_THRESHOLD = 0.2;
export const THROTTLE_PICKUP_SECONDS = 0.3;
export const MARKER_MERGE_DISTANCE_M = 100;
export const MARKER_MATCH_WINDOW_M = 150;
export const MIN_REFERENCE_COVERAGE = 0.5;

export interface MarkerSample {
  timeS: number;
  lapDistanceM: number;
  speedMps: number;
  brake: number;
  throttle: number;
}

export interface MarkerReferenceLap {
  lapTimeS: number;
  brakes: readonly BrakeMarker[];
  throttles: readonly ThrottleMarker[];
}

export interface ExtractedMarkers {
  brakes: BrakeMarker[];
  throttles: ThrottleMarker[];
  coverageM: number;
}

interface BrakeZone {
  marker: BrakeMarker | null;
  minSpeedMps: number;
  minSpeedAtBrakeReleaseMps: number;
  peakBrake: number;
  brakeLowSince: number | null;
  ended: boolean;
  sawRelease: boolean;
  pickedUp: boolean;
  pickupRun: { timeS: number; lapDistanceM: number; speedMps: number; minSpeedMps: number } | null;
}

/** Distance from the end of the lap within which a first sample still belongs to the previous lap. */
const LAP_START_WRAP_WINDOW_M = 200;

export interface ReportedLapPosition {
  positionM: number;
  trackLengthM: number;
}

/**
 * Position along the lap as the game reports it. Driven distance depends on the line taken and
 * drifts tens of metres per lap, so markers anchor here whenever the game supplies a track position.
 */
export function reportedLapPosition(packet: TelemetryPacket, trackLengthM: number): ReportedLapPosition | null {
  const { ams2, iracing, lmu } = packet;
  if (ams2 && ams2.trackLengthM > 0 && Number.isFinite(ams2.lapDistanceM)) return { positionM: ams2.lapDistanceM, trackLengthM: ams2.trackLengthM };
  if (iracing && iracing.trackLengthM > 0 && Number.isFinite(iracing.lapDistancePct)) {
    return { positionM: iracing.lapDistancePct * iracing.trackLengthM, trackLengthM: iracing.trackLengthM };
  }
  if (lmu && lmu.trackLengthM > 0 && lmu.lapDistanceM !== undefined && Number.isFinite(lmu.lapDistanceM)) {
    return { positionM: lmu.lapDistanceM, trackLengthM: lmu.trackLengthM };
  }
  const fraction = packet.acc?.acEvo?.normalizedCarPosition;
  if (fraction !== undefined && Number.isFinite(fraction) && trackLengthM > 0) return { positionM: fraction * trackLengthM, trackLengthM };
  return null;
}

/** Lap position of every packet in a recorded lap, unwrapped across the start/finish line. */
export function lapPositions(packets: readonly TelemetryPacket[], lapDistStart: number, trackLengthM: number): number[] {
  const positions: number[] = [];
  let offsetM = 0;
  let previous: number | null = null;
  for (const packet of packets) {
    const reported = reportedLapPosition(packet, trackLengthM);
    if (!reported) {
      positions.push(packet.DistanceTraveled - lapDistStart);
      continue;
    }
    const half = reported.trackLengthM / 2;
    if (previous === null) offsetM = reported.positionM > reported.trackLengthM - LAP_START_WRAP_WINDOW_M ? -reported.trackLengthM : 0;
    else if (reported.positionM - previous < -half) offsetM += reported.trackLengthM;
    else if (reported.positionM - previous > half) offsetM -= reported.trackLengthM;
    previous = reported.positionM;
    positions.push(reported.positionM + offsetM);
  }
  return positions;
}

export function sampleFromPacket(packet: TelemetryPacket, lapDistanceM: number): MarkerSample | null {
  if (!Number.isFinite(lapDistanceM) || !Number.isFinite(packet.CurrentLap) || !Number.isFinite(packet.Speed)) return null;
  return {
    timeS: packet.CurrentLap,
    lapDistanceM,
    speedMps: packet.Speed,
    brake: (packet.Brake || 0) / 255,
    throttle: (packet.Accel || 0) / 255,
  };
}

/** Incremental brake onset / throttle pickup detector; one instance per lap. */
export class MarkerExtractor {
  readonly brakes: BrakeMarker[] = [];
  readonly throttles: ThrottleMarker[] = [];
  private lowSince: number | null = null;
  private armed = false;
  private zone: BrakeZone | null = null;

  push(s: MarkerSample): void {
    const brakeLow = s.brake < BRAKE_ARM_THRESHOLD;
    this.updateArming(s, brakeLow);
    this.startZoneOnOnset(s);
    if (this.zone) this.advanceZone(this.zone, s, brakeLow);
  }

  private updateArming(s: MarkerSample, brakeLow: boolean): void {
    if (!brakeLow) {
      this.lowSince = null;
      return;
    }
    if (this.lowSince === null) {
      this.lowSince = s.timeS;
      this.armed = false;
    }
    if (s.timeS - this.lowSince >= BRAKE_ARM_SECONDS) this.armed = true;
  }

  private startZoneOnOnset(s: MarkerSample): void {
    if (!this.armed || s.brake < BRAKE_ONSET_THRESHOLD) return;
    this.armed = false;
    if (s.speedMps >= MIN_BRAKE_SPEED_MPS) this.startZone(s);
  }

  private advanceZone(zone: BrakeZone, s: MarkerSample, brakeLow: boolean): void {
    if (!zone.pickedUp) zone.minSpeedMps = Math.min(zone.minSpeedMps, s.speedMps);
    if (!zone.ended) this.trackZoneEnd(zone, s, brakeLow);
    if (brakeLow) zone.sawRelease = true;
    if (!zone.pickedUp && zone.sawRelease) this.trackPickup(zone, s, brakeLow);
  }

  private startZone(s: MarkerSample): void {
    const previous = this.brakes[this.brakes.length - 1];
    const keep = !previous || s.lapDistanceM - previous.lapDistanceM >= MARKER_MERGE_DISTANCE_M;
    const marker: BrakeMarker | null = keep
      ? { lapDistanceM: s.lapDistanceM, entrySpeedMps: s.speedMps, peakBrake: s.brake, minSpeedMps: s.speedMps }
      : null;
    if (marker) this.brakes.push(marker);
    this.zone = {
      marker,
      minSpeedMps: s.speedMps,
      minSpeedAtBrakeReleaseMps: s.speedMps,
      peakBrake: s.brake,
      brakeLowSince: null,
      ended: false,
      sawRelease: false,
      pickedUp: false,
      pickupRun: null,
    };
  }

  private trackZoneEnd(zone: BrakeZone, s: MarkerSample, brakeLow: boolean): void {
    if (!brakeLow) {
      zone.brakeLowSince = null;
      if (s.brake > zone.peakBrake) {
        zone.peakBrake = s.brake;
        if (zone.marker) zone.marker.peakBrake = s.brake;
      }
      return;
    }
    if (zone.brakeLowSince === null) {
      zone.brakeLowSince = s.timeS;
      zone.minSpeedAtBrakeReleaseMps = zone.minSpeedMps;
    }
    if (s.timeS - zone.brakeLowSince >= BRAKE_ZONE_END_SECONDS) {
      zone.ended = true;
      if (zone.marker) zone.marker.minSpeedMps = zone.minSpeedAtBrakeReleaseMps;
    }
  }

  private trackPickup(zone: BrakeZone, s: MarkerSample, brakeLow: boolean): void {
    if (!brakeLow || s.throttle < THROTTLE_PICKUP_THRESHOLD) {
      zone.pickupRun = null;
      return;
    }
    zone.pickupRun ??= {
      timeS: s.timeS,
      lapDistanceM: s.lapDistanceM,
      speedMps: s.speedMps,
      minSpeedMps: zone.minSpeedMps,
    };
    const run = zone.pickupRun;
    if (s.timeS - run.timeS < THROTTLE_PICKUP_SECONDS) return;
    zone.pickedUp = true;
    zone.ended = true;
    if (zone.marker) zone.marker.minSpeedMps = run.minSpeedMps;
    const previous = this.throttles[this.throttles.length - 1];
    if (!previous || run.lapDistanceM - previous.lapDistanceM >= MARKER_MERGE_DISTANCE_M) {
      this.throttles.push({ lapDistanceM: run.lapDistanceM, pickupSpeedMps: run.speedMps, minSpeedMps: run.minSpeedMps });
    }
  }
}

export function extractInputMarkers(packets: readonly TelemetryPacket[], lapDistStart: number, trackLengthM: number): ExtractedMarkers {
  const extractor = new MarkerExtractor();
  const positions = lapPositions(packets, lapDistStart, trackLengthM);
  let minDistance = Infinity;
  let maxDistance = -Infinity;
  for (let index = 0; index < packets.length; index++) {
    const sample = sampleFromPacket(packets[index]!, positions[index]!);
    if (!sample) continue;
    if (sample.lapDistanceM < minDistance) minDistance = sample.lapDistanceM;
    if (sample.lapDistanceM > maxDistance) maxDistance = sample.lapDistanceM;
    extractor.push(sample);
  }
  return {
    brakes: extractor.brakes,
    throttles: extractor.throttles,
    coverageM: maxDistance > minDistance ? maxDistance - minDistance : 0,
  };
}

/** Count of markers with `lapDistanceM <= limitM`; markers are sorted ascending. */
export function countMarkersUpTo(markers: readonly { lapDistanceM: number }[], limitM: number): number {
  let lo = 0;
  let hi = markers.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (markers[mid]!.lapDistanceM <= limitM) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function nextMarker<T extends { lapDistanceM: number }>(
  markers: readonly T[],
  lapDistanceM: number,
  trackLengthM: number,
): UpcomingMarker<T> | null {
  if (markers.length === 0) return null;
  const index = countMarkersUpTo(markers, lapDistanceM);
  if (index < markers.length) {
    const marker = markers[index]!;
    return { distanceToM: marker.lapDistanceM - lapDistanceM, marker };
  }
  const marker = markers[0]!;
  return { distanceToM: Math.max(0, marker.lapDistanceM + trackLengthM - lapDistanceM), marker };
}

/** Live marker nearest to the reference marker within the match window, or null. */
export function matchLiveMarker<T extends { lapDistanceM: number }>(live: readonly T[], referenceDistanceM: number): T | null {
  let best: T | null = null;
  let bestGap = MARKER_MATCH_WINDOW_M;
  for (const candidate of live) {
    const gap = Math.abs(candidate.lapDistanceM - referenceDistanceM);
    if (gap <= bestGap) {
      best = candidate;
      bestGap = gap;
    }
  }
  return best;
}

export function brakeResult(live: BrakeMarker, reference: BrakeMarker): MarkerResult {
  return { deltaM: live.lapDistanceM - reference.lapDistanceM };
}

export function throttleResult(live: ThrottleMarker, reference: ThrottleMarker): MarkerResult {
  return { deltaM: live.lapDistanceM - reference.lapDistanceM };
}
