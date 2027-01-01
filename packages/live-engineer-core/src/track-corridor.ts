import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { toVehicleOffset } from "@raceiq/shared/telemetry/world-frame";

type CorridorSide = "left" | "centre" | "right";
type CorridorClearSide = CorridorSide | "none";

interface CorridorFix {
  /** 0 at the data's left edge, 1 at its right edge. */
  t: number;
  widthM: number;
  tangentX: number;
  tangentZ: number;
  /** Unit vector from the data left edge to the data right edge at this cross-section. */
  crossX: number;
  crossZ: number;
}

export interface StoppedCar {
  x: number;
  z: number;
  /** Unit travel direction before the stop; 0/0 when unknown. */
  headX: number;
  headZ: number;
}

interface ClusterReading {
  side: CorridorSide;
  blocking: boolean;
  anyBlocking: boolean;
  coverage: number;
  clearSide: CorridorClearSide;
}

const CELL_M = 64;
const MAX_SNAP_M = 60;
const LOOP_CLOSE_M = 50;
const ALIGNED_COS = 0.5;
const HANDEDNESS_SAMPLES = 400;
const MIN_CROSS_M = 1;
const CAR_LENGTH_M = 4.6;
const CAR_WIDTH_M = 2;
const BLOCKING_TOLERANCE_M = 1;
const MIN_GAP_M = 3;

const cellKey = (ix: number, iz: number): number => ix * 200_003 + iz;

const sideOf = (t: number): CorridorSide => (t < 1 / 3 ? "left" : t > 2 / 3 ? "right" : "centre");

interface EdgeHit {
  x: number;
  z: number;
  tx: number;
  tz: number;
  distance: number;
  /** Position along the edge polyline, 0..1. */
  along: number;
}

class Edge {
  private readonly cells = new Map<number, number[]>();
  private readonly xs: Float64Array;
  private readonly zs: Float64Array;
  readonly segments: number;
  private readonly cumulative: Float64Array;

  constructor(points: readonly Point[]) {
    const n = points.length;
    this.xs = new Float64Array(n);
    this.zs = new Float64Array(n);
    for (let i = 0; i < n; i += 1) {
      this.xs[i] = points[i]!.x;
      this.zs[i] = points[i]!.z;
    }
    const closes = Math.hypot(this.xs[0]! - this.xs[n - 1]!, this.zs[0]! - this.zs[n - 1]!) < LOOP_CLOSE_M;
    this.segments = closes ? n : n - 1;
    for (let i = 0; i < this.segments; i += 1) this.insert(i);
    this.cumulative = new Float64Array(this.segments + 1);
    for (let i = 0; i < this.segments; i += 1) {
      const e = this.end(i);
      this.cumulative[i + 1] = this.cumulative[i]! + Math.hypot(this.xs[e]! - this.xs[i]!, this.zs[e]! - this.zs[i]!);
    }
  }

  get lengthM(): number {
    return this.cumulative[this.segments]!;
  }

  private end(segment: number): number {
    return (segment + 1) % this.xs.length;
  }

  private insert(segment: number): void {
    const ax = this.xs[segment]!;
    const az = this.zs[segment]!;
    const e = this.end(segment);
    const bx = this.xs[e]!;
    const bz = this.zs[e]!;
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / (CELL_M / 2)));
    let lastKey = Number.NaN;
    for (let s = 0; s <= steps; s += 1) {
      const u = s / steps;
      const key = cellKey(Math.floor((ax + (bx - ax) * u) / CELL_M), Math.floor((az + (bz - az) * u) / CELL_M));
      if (key === lastKey) continue;
      lastKey = key;
      const bucket = this.cells.get(key);
      if (bucket) bucket.push(segment);
      else this.cells.set(key, [segment]);
    }
  }

  midpoint(segment: number): { x: number; z: number; tx: number; tz: number } {
    const e = this.end(segment);
    const sx = this.xs[e]! - this.xs[segment]!;
    const sz = this.zs[e]! - this.zs[segment]!;
    const length = Math.hypot(sx, sz) || 1;
    return { x: this.xs[segment]! + sx / 2, z: this.zs[segment]! + sz / 2, tx: sx / length, tz: sz / length };
  }

  /** Nearest segment point; segments running along `hint` win over any others (crossovers). */
  nearest(x: number, z: number, hintX: number, hintZ: number): EdgeHit | null {
    const ix = Math.floor(x / CELL_M);
    const iz = Math.floor(z / CELL_M);
    const hinted = hintX !== 0 || hintZ !== 0;
    let aligned = -1;
    let alignedDistance2 = Number.POSITIVE_INFINITY;
    let any = -1;
    let anyDistance2 = Number.POSITIVE_INFINITY;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        const bucket = this.cells.get(cellKey(ix + dx, iz + dz));
        if (!bucket) continue;
        for (const segment of bucket) {
          const ax = this.xs[segment]!;
          const az = this.zs[segment]!;
          const e = this.end(segment);
          const sx = this.xs[e]! - ax;
          const sz = this.zs[e]! - az;
          const length2 = sx * sx + sz * sz;
          if (length2 === 0) continue;
          const u = Math.min(1, Math.max(0, ((x - ax) * sx + (z - az) * sz) / length2));
          const offX = x - ax - sx * u;
          const offZ = z - az - sz * u;
          const distance2 = offX * offX + offZ * offZ;
          if (distance2 < anyDistance2) {
            any = segment;
            anyDistance2 = distance2;
          }
          if (hinted && distance2 < alignedDistance2 && Math.abs(sx * hintX + sz * hintZ) >= ALIGNED_COS * Math.sqrt(length2)) {
            aligned = segment;
            alignedDistance2 = distance2;
          }
        }
      }
    }
    if (aligned >= 0) return this.hit(aligned, x, z);
    return any >= 0 ? this.hit(any, x, z) : null;
  }

  private hit(segment: number, x: number, z: number): EdgeHit {
    const ax = this.xs[segment]!;
    const az = this.zs[segment]!;
    const e = this.end(segment);
    const sx = this.xs[e]! - ax;
    const sz = this.zs[e]! - az;
    const length = Math.hypot(sx, sz);
    const u = Math.min(1, Math.max(0, ((x - ax) * sx + (z - az) * sz) / (length * length)));
    const px = ax + sx * u;
    const pz = az + sz * u;
    return {
      x: px, z: pz, tx: sx / length, tz: sz / length, distance: Math.hypot(x - px, z - pz),
      along: (this.cumulative[segment]! + length * u) / (this.cumulative[this.segments]! || 1),
    };
  }
}

/**
 * Track edges as two independent polylines: the bundled left and right edges are not paired by index, so each
 * cross-section is rebuilt from geometry as the segment between the nearest points on both edges.
 */
export interface TrackEdges { leftEdge: readonly Point[]; rightEdge: readonly Point[] }

export class TrackCorridorIndex {
  private readonly left: Edge;
  private readonly right: Edge;
  /** True when the data's left-to-right direction points to the driver's right when travelling along increasing index. */
  private readonly leftIsLeft: boolean;

  private constructor(left: Edge, right: Edge, leftIsLeft: boolean) {
    this.left = left;
    this.right = right;
    this.leftIsLeft = leftIsLeft;
  }

  static build(left: readonly Point[], right: readonly Point[]): TrackCorridorIndex | null {
    if (left.length < 2 || right.length < 2) return null;
    const leftEdge = new Edge(left);
    const rightEdge = new Edge(right);
    const stride = Math.max(1, Math.floor(leftEdge.segments / HANDEDNESS_SAMPLES));
    let rightward = 0;
    let leftward = 0;
    for (let segment = 0; segment < leftEdge.segments; segment += stride) {
      const mid = leftEdge.midpoint(segment);
      const hit = rightEdge.nearest(mid.x, mid.z, mid.tx, mid.tz);
      if (!hit || hit.distance < MIN_CROSS_M) continue;
      if (toVehicleOffset(hit.x - mid.x, hit.z - mid.z, { x: mid.tx, z: mid.tz }).rightM > 0) rightward += 1;
      else leftward += 1;
    }
    if (rightward + leftward === 0) return null;
    return new TrackCorridorIndex(leftEdge, rightEdge, rightward >= leftward);
  }

  /** `hint` is the expected direction of travel at the query; it picks the right layer where the track crosses itself. */
  locate(x: number, z: number, hintX = 0, hintZ = 0): CorridorFix | null {
    const l = this.left.nearest(x, z, hintX, hintZ);
    const r = this.right.nearest(x, z, hintX, hintZ);
    if (!l || !r || Math.min(l.distance, r.distance) > MAX_SNAP_M) return null;
    const wx = r.x - l.x;
    const wz = r.z - l.z;
    const width2 = wx * wx + wz * wz;
    if (width2 === 0) return null;
    return { t: ((x - l.x) * wx + (z - l.z) * wz) / width2, widthM: Math.sqrt(width2), tangentX: l.tx, tangentZ: l.tz, crossX: wx / Math.sqrt(width2), crossZ: wz / Math.sqrt(width2) };
  }

  /** Metres from the point to the nearer edge, 0 between the edges; null when off the corridor. */
  distanceOutside(x: number, z: number): number | null {
    const fix = this.locate(x, z, 0, 0);
    return fix && Math.max(0, -fix.t, fix.t - 1) * fix.widthM;
  }

  /** Lap fraction (0..1) of the corridor position nearest the point; null when no edge is within `maxDistM`. */
  fractionAt(x: number, z: number, maxDistM: number): number | null {
    const l = this.left.nearest(x, z, 0, 0);
    const r = this.right.nearest(x, z, 0, 0);
    if (!l || !r || Math.min(l.distance, r.distance) > maxDistM) return null;
    const wrap = Math.abs(l.along - r.along) > 0.5 ? 1 : 0;
    return (((l.along + r.along + wrap) / 2) % 1 + 1) % 1;
  }

  get lengthM(): number {
    return (this.left.lengthM + this.right.lengthM) / 2;
  }

  /** +1 when travelling towards increasing lap fraction, -1 against it; null when off the corridor. */
  travelDirection(x: number, z: number, headX: number, headZ: number): 1 | -1 | null {
    const fix = this.locate(x, z, headX, headZ);
    return fix ? (fix.tangentX * headX + fix.tangentZ * headZ < 0 ? -1 : 1) : null;
  }

  /**
   * True when the driver's left/right is the data's right/left. Fixed per layout handedness and the player's
   * direction along the edge, so it cannot flip mid-lap. Null when the player is off the corridor.
   */
  mirroredFor(playerX: number, playerZ: number, headX: number, headZ: number): boolean | null {
    const fix = this.locate(playerX, playerZ, headX, headZ);
    return fix ? (fix.tangentX * headX + fix.tangentZ * headZ < 0) === this.leftIsLeft : null;
  }

  /** `cars[0]` supplies side/blocking; every car contributes to coverage and the clear gap. */
  measure(mirrored: boolean, cars: readonly StoppedCar[]): ClusterReading | null {
    const anchor = this.locate(cars[0]!.x, cars[0]!.z, cars[0]!.headX, cars[0]!.headZ);
    if (!anchor) return null;
    const widthM = anchor.widthM;
    const intervals: [number, number][] = [];
    let anyBlocking = false;
    let side: CorridorSide = "centre";
    let blocking = false;
    for (let index = 0; index < cars.length; index += 1) {
      const car = cars[index]!;
      const fix = index === 0 ? anchor : this.locate(car.x, car.z, car.headX, car.headZ);
      if (!fix) continue;
      const t = mirrored ? 1 - fix.t : fix.t;
      const inside = t >= -BLOCKING_TOLERANCE_M / fix.widthM && t <= 1 + BLOCKING_TOLERANCE_M / fix.widthM;
      anyBlocking ||= inside;
      if (index === 0) {
        side = sideOf(t);
        blocking = inside;
      }
      const known = car.headX !== 0 || car.headZ !== 0;
      const footprint = known
        ? CAR_LENGTH_M * Math.abs(car.headX * fix.tangentZ - car.headZ * fix.tangentX) + CAR_WIDTH_M * Math.abs(car.headX * fix.tangentX + car.headZ * fix.tangentZ)
        : CAR_LENGTH_M;
      const centre = t * widthM;
      const low = Math.max(0, centre - footprint / 2);
      const high = Math.min(widthM, centre + footprint / 2);
      if (high > low) intervals.push([low, high]);
    }
    intervals.sort((a, b) => a[0] - b[0]);
    let occupied = 0;
    let widest = 0;
    let widestCentre = 0;
    let cursor = 0;
    const closeGap = (until: number): void => {
      if (until - cursor > widest) {
        widest = until - cursor;
        widestCentre = (until + cursor) / 2;
      }
    };
    for (const [low, high] of intervals) {
      if (low > cursor) closeGap(low);
      if (high > cursor) {
        occupied += high - Math.max(low, cursor);
        cursor = high;
      }
    }
    closeGap(widthM);
    const clearSide: CorridorClearSide = widest < MIN_GAP_M ? "none" : sideOf(widestCentre / widthM);
    return { side, blocking: anyBlocking && blocking, anyBlocking, coverage: Math.min(1, occupied / widthM), clearSide };
  }
}
