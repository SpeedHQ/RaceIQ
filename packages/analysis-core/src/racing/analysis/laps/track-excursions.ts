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
function stationCentres(corridor: TrackCorridor, stations: number) {
  const x = new Float64Array(stations);
  const z = new Float64Array(stations);
  for (let i = 0; i < stations; i++) {
    x[i] = (corridor.leftEdge[i].x + corridor.rightEdge[i].x) / 2;
    z[i] = (corridor.leftEdge[i].z + corridor.rightEdge[i].z) / 2;
  }
  return { x, z };
}

function createCrossSection(left: Point, right: Point) {
  const acrossX = right.x - left.x;
  const acrossZ = right.z - left.z;
  const width = Math.hypot(acrossX, acrossZ);
  if (!(width > 0)) return undefined;
  // Position along the cross-section, 0 at the left edge and `width` at the right.
  const along = (px: number, pz: number) => ((px - left.x) * acrossX + (pz - left.z) * acrossZ) / width;
  const beyond = (offset: number) => (offset < 0 ? -offset : offset > width ? offset - width : 0);
  return (px: number, pz: number) => beyond(along(px, pz));
}

function countWheelsBeyond(
  distanceBeyond: (x: number, z: number) => number,
  x: number,
  z: number,
  yaw: number,
  footprint: CarFootprint,
): number {
  const forwardX = Math.sin(yaw);
  const forwardZ = Math.cos(yaw);
  let out = 0;
  for (const longitudinal of [footprint.halfWheelbase, -footprint.halfWheelbase]) {
    for (const lateral of [footprint.halfTrack, -footprint.halfTrack]) {
      const wheelX = x + longitudinal * forwardX + lateral * forwardZ;
      const wheelZ = z + longitudinal * forwardZ - lateral * forwardX;
      if (distanceBeyond(wheelX, wheelZ) > 0) out++;
    }
  }
  return out;
}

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
  const centres = stationCentres(corridor, stations);
  const nearest = createNearestStation(centres.x, centres.z);
  const nearPitLane = createPitLaneReach(corridor.pitLane);

  for (let frame = 0; frame < packets.length; frame++) {
    const packet = packets[frame];
    const x = packet.PositionX;
    const z = packet.PositionZ;
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(packet.Yaw)) continue;
    if (reportsPit(packet) || nearPitLane(x, z)) pit[frame] = 1;

    const { station } = nearest(x, z);
    const distanceBeyond = createCrossSection(corridor.leftEdge[station], corridor.rightEdge[station]);
    if (!distanceBeyond) continue;
    carOutside[frame] = distanceBeyond(x, z);
    count[frame] = countWheelsBeyond(distanceBeyond, x, z, packet.Yaw, footprint);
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
  let run: { start: number; end: number; maxWheelsOut: number; frames: number; gap: number } | undefined;
  const flush = () => {
    if (run && run.frames >= minFrames) runs.push({ start: run.start, end: run.end, maxWheelsOut: run.maxWheelsOut });
    run = undefined;
  };
  for (let i = 0; i < wheels.count.length; i++) {
    const out = wheels.pit[i] ? 0 : wheels.count[i];
    if (out > 0) {
      run ??= { start: i, end: i, maxWheelsOut: 0, frames: 0, gap: 0 };
      run.end = i;
      run.frames++;
      run.gap = 0;
      run.maxWheelsOut = Math.max(run.maxWheelsOut, out);
    } else if (run) {
      run.gap += positiveStep(dt, i);
      if (run.gap > mergeGapSeconds + 1e-9 || !(dt[i] > 0)) flush();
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
function positiveStep(dt: readonly number[], index: number): number {
  return dt[index] > 0 ? dt[index] : 0;
}

function padFlagged(mask: Uint8Array, flagged: Uint8Array, dt: readonly number[], padSeconds: number, direction: 1 | -1) {
  const n = flagged.length;
  const stepOffset = direction === 1 ? -1 : 0;
  let since = Infinity;
  for (let k = 0; k < n; k++) {
    const i = direction === 1 ? k : n - 1 - k;
    since = flagged[i] ? 0 : since + positiveStep(dt, i + stepOffset);
    if (since <= padSeconds) mask[i] = 1;
  }
}

export function fittingMask(wheels: WheelsOutside, dt: readonly number[], padSeconds = 0.5): Uint8Array {
  const n = wheels.count.length;
  const flagged = new Uint8Array(n);
  for (let i = 0; i < n; i++) flagged[i] = !wheels.pit[i] && wheels.count[i] >= 2 ? 1 : 0;
  const mask = Uint8Array.from(flagged);
  padFlagged(mask, flagged, dt, padSeconds, 1);
  padFlagged(mask, flagged, dt, padSeconds, -1);
  return mask;
}
