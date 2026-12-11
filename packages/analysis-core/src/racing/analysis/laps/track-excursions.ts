import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

export interface TrackCorridor {
  /** Paired edge stations: `leftEdge[i]` and `rightEdge[i]` form one cross-section. */
  leftEdge: readonly Point[];
  rightEdge: readonly Point[];
  pitLane?: readonly Point[] | null;
}

/** Distances from the car's position reference to its wheel contact points, in metres. */
export interface CarFootprint {
  halfWheelbase: number;
  halfTrack: number;
}

export const DEFAULT_CAR_FOOTPRINT: CarFootprint = { halfWheelbase: 1.35, halfTrack: 0.8 };

export interface WheelsOutside {
  /** Wheels beyond the track edges per frame, 0–4. */
  count: Uint8Array;
  /** Frames within reach of the pit lane, where crossing the edge line is expected. */
  pit: Uint8Array;
  /** Distance of the car's position outside the corridor per frame, 0 when inside. */
  carOutside: Float32Array;
}

export interface TrackExcursion {
  start: number;
  end: number;
  maxWheelsOut: number;
}

const SEARCH_WINDOW = 60;
const RESCAN_DISTANCE = 50;
const PIT_LANE_REACH = 6;

/**
 * Nearest-station search that walks with the car: a local window around the
 * previous station, and a full rescan only when the car is far from it (first
 * frame, teleports, lap wrap). The local window keeps hairpins and parallel
 * sections from jumping to the wrong side of the track.
 */
function createNearestStation(xs: Float64Array, zs: Float64Array) {
  const n = xs.length;
  let hint = -1;
  const scan = (x: number, z: number, from: number, to: number) => {
    let best = hint;
    let bestDistance = Infinity;
    for (let k = from; k <= to; k++) {
      const i = ((k % n) + n) % n;
      const distance = (x - xs[i]) ** 2 + (z - zs[i]) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i;
      }
    }
    return { best, bestDistance };
  };
  return (x: number, z: number) => {
    let found = hint < 0 ? scan(x, z, 0, n - 1) : scan(x, z, hint - SEARCH_WINDOW, hint + SEARCH_WINDOW);
    if (found.bestDistance > RESCAN_DISTANCE ** 2) {
      const full = scan(x, z, 0, n - 1);
      if (full.bestDistance < found.bestDistance) found = full;
    }
    hint = found.best;
    return { station: found.best, distance: Math.sqrt(found.bestDistance) };
  };
}

function createPitLaneReach(pitLane: readonly Point[] | null | undefined): (x: number, z: number) => boolean {
  if (!pitLane || pitLane.length < 2) return () => false;
  const nearest = createNearestStation(Float64Array.from(pitLane, (point) => point.x), Float64Array.from(pitLane, (point) => point.z));
  let fromX = 0;
  let fromZ = 0;
  let clearRadius = 0;
  return (x, z) => {
    // The pit lane cannot come within reach until the car has moved `clearRadius` from the last search, so most of a lap skips it.
    if (Math.hypot(x - fromX, z - fromZ) < clearRadius) return false;
    const { distance } = nearest(x, z);
    fromX = x;
    fromZ = z;
    clearRadius = distance - PIT_LANE_REACH;
    return distance <= PIT_LANE_REACH;
  };
}

function reportsPit(packet: TelemetryPacket): boolean {
  return (packet.acc?.pitStatus ?? "out") !== "out";
}

/**
 * Counts wheels beyond the track edges for every frame. Wheel contact points
 * come from the car position and `Yaw` (forward = (sin Yaw, cos Yaw), checked
 * for ACC, AC Evo and FM against the direction of travel). A wheel is out when
 * it lies beyond the left or right edge of the cross-section nearest the car.
 */
export function wheelsOutside(
  packets: readonly TelemetryPacket[],
  corridor: TrackCorridor,
  footprint: CarFootprint = DEFAULT_CAR_FOOTPRINT,
): WheelsOutside {
  const stations = Math.min(corridor.leftEdge.length, corridor.rightEdge.length);
  const count = new Uint8Array(packets.length);
  const pit = new Uint8Array(packets.length);
  const carOutside = new Float32Array(packets.length);
  if (stations < 3) return { count, pit, carOutside };
  const centreX = new Float64Array(stations);
  const centreZ = new Float64Array(stations);
  for (let i = 0; i < stations; i++) {
    centreX[i] = (corridor.leftEdge[i].x + corridor.rightEdge[i].x) / 2;
    centreZ[i] = (corridor.leftEdge[i].z + corridor.rightEdge[i].z) / 2;
  }
  const nearest = createNearestStation(centreX, centreZ);
  const nearPitLane = createPitLaneReach(corridor.pitLane);
  const wheelOffsets = [
    [footprint.halfWheelbase, footprint.halfTrack],
    [footprint.halfWheelbase, -footprint.halfTrack],
    [-footprint.halfWheelbase, footprint.halfTrack],
    [-footprint.halfWheelbase, -footprint.halfTrack],
  ] as const;

  for (let frame = 0; frame < packets.length; frame++) {
    const packet = packets[frame];
    const x = packet.PositionX;
    const z = packet.PositionZ;
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(packet.Yaw)) continue;
    if (reportsPit(packet) || nearPitLane(x, z)) pit[frame] = 1;

    const { station } = nearest(x, z);
    const left = corridor.leftEdge[station];
    const right = corridor.rightEdge[station];
    const acrossX = right.x - left.x;
    const acrossZ = right.z - left.z;
    const width = Math.hypot(acrossX, acrossZ);
    if (!(width > 0)) continue;
    // Position along the cross-section, 0 at the left edge and `width` at the right.
    const along = (px: number, pz: number) => ((px - left.x) * acrossX + (pz - left.z) * acrossZ) / width;
    const beyond = (offset: number) => (offset < 0 ? -offset : offset > width ? offset - width : 0);

    carOutside[frame] = beyond(along(x, z));
    const forwardX = Math.sin(packet.Yaw);
    const forwardZ = Math.cos(packet.Yaw);
    let out = 0;
    for (const [longitudinal, lateral] of wheelOffsets) {
      const wheelX = x + longitudinal * forwardX + lateral * forwardZ;
      const wheelZ = z + longitudinal * forwardZ - lateral * forwardX;
      if (beyond(along(wheelX, wheelZ)) > 0) out++;
    }
    count[frame] = out;
  }
  return { count, pit, carOutside };
}

/**
 * Runs of frames with at least one wheel out, outside the pit lane. Gaps under
 * `mergeGapSeconds` join runs; runs shorter than `minFrames` are dropped.
 */
export function trackExcursions(
  wheels: WheelsOutside,
  dt: readonly number[],
  { minFrames = 3, mergeGapSeconds = 0.2 }: { minFrames?: number; mergeGapSeconds?: number } = {},
): TrackExcursion[] {
  const runs: TrackExcursion[] = [];
  let start = -1;
  let end = -1;
  let maxWheelsOut = 0;
  let frames = 0;
  let gap = 0;
  const flush = () => {
    if (start >= 0 && frames >= minFrames) runs.push({ start, end, maxWheelsOut });
    start = -1;
    maxWheelsOut = 0;
    frames = 0;
    gap = 0;
  };
  for (let i = 0; i < wheels.count.length; i++) {
    const out = wheels.pit[i] ? 0 : wheels.count[i];
    if (out > 0) {
      if (start < 0) start = i;
      end = i;
      frames++;
      gap = 0;
      if (out > maxWheelsOut) maxWheelsOut = out;
    } else if (start >= 0) {
      gap += dt[i] > 0 ? dt[i] : 0;
      if (gap > mergeGapSeconds + 1e-9 || !(dt[i] > 0)) flush();
    }
  }
  flush();
  return runs;
}

/** Median distance of the car outside the corridor; large values mean the boundaries are in another frame. */
export function medianCarOutside(wheels: WheelsOutside): number {
  if (wheels.carOutside.length === 0) return 0;
  const sorted = Float32Array.from(wheels.carOutside).sort();
  return sorted[Math.floor(sorted.length / 2)];
}

/** Frames the grip fit and line-offset checks must ignore: 2 or more wheels out (pit frames aside), padded by `padSeconds` each side. */
export function fittingMask(wheels: WheelsOutside, dt: readonly number[], padSeconds = 0.5): Uint8Array {
  const n = wheels.count.length;
  const mask = new Uint8Array(n);
  const flagged = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!wheels.pit[i] && wheels.count[i] >= 2) {
      flagged[i] = 1;
      mask[i] = 1;
    }
  }
  let since = Infinity;
  for (let i = 0; i < n; i++) {
    if (flagged[i]) since = 0;
    else if (i > 0) since += dt[i - 1] > 0 ? dt[i - 1] : 0;
    if (since <= padSeconds) mask[i] = 1;
  }
  since = Infinity;
  for (let i = n - 1; i >= 0; i--) {
    if (flagged[i]) since = 0;
    else since += dt[i] > 0 ? dt[i] : 0;
    if (since <= padSeconds) mask[i] = 1;
  }
  return mask;
}
