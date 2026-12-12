import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";

const SEARCH_BEHIND = 20;
const SEARCH_AHEAD = 80;

const midpointDistance = (p: Point, r: Point, l: Point) => Math.hypot(p.x - (r.x + l.x) / 2, p.z - (r.z + l.z) / 2);

function nearestStation(line: Point[], r: Point, l: Point) {
  let best = Infinity, index = -1;
  for (let k = 0; k < line.length; k++) {
    const d = midpointDistance(line[k], r, l);
    if (d < best) { best = d; index = k; }
  }
  return index;
}

function windowIndex(cursor: number, offset: number, m: number, closed: boolean) {
  return closed ? (((cursor + offset) % m) + m) % m : cursor + offset;
}

function crossingFraction(a: Point, b: Point, r: Point, sx: number, sz: number): number | null {
  const vx = b.x - a.x, vz = b.z - a.z;
  const denominator = sx * vz - sz * vx;
  if (Math.abs(denominator) < 1e-12) return null;
  const t = ((a.x - r.x) * vz - (a.z - r.z) * vx) / denominator;
  const u = ((a.x - r.x) * sz - (a.z - r.z) * sx) / denominator;
  return t < 0 || t > 1 || u < 0 || u > 1 ? null : t;
}

function nearestCrossing(line: Point[], r: Point, sx: number, sz: number, cursor: number, closed: boolean) {
  const m = line.length;
  const segments = closed ? m : m - 1;
  let found = -1, foundT = 0, foundGap = Infinity;
  for (let o = -SEARCH_BEHIND; o <= SEARCH_AHEAD; o++) {
    const k = windowIndex(cursor, o, m, closed);
    if (k < 0 || k >= segments) continue;
    const t = crossingFraction(line[k], line[(k + 1) % m], r, sx, sz);
    if (t !== null && Math.abs(o) < foundGap) { found = k; foundT = t; foundGap = Math.abs(o); }
  }
  return { found, t: foundT };
}

function nearestInWindow(line: Point[], r: Point, l: Point, cursor: number, closed: boolean) {
  const m = line.length;
  let best = Infinity, found = -1;
  for (let o = -SEARCH_BEHIND; o <= SEARCH_AHEAD; o++) {
    const k = closed ? windowIndex(cursor, o, m, true) : Math.min(m - 1, Math.max(0, cursor + o));
    const d = midpointDistance(line[k], r, l);
    if (d < best) { best = d; found = k; }
  }
  return found;
}

/**
 * Where the solved line crosses each edge station's cross-section, right edge 0 to left edge 1.
 * -1 marks a station the line never crosses (a section twisted by doubled-back edge data).
 */
export function stationFractions(leftEdge: Point[], rightEdge: Point[], line: Point[], closed: boolean): number[] {
  const fractions: number[] = [];
  let cursor = -1;
  for (let i = 0; i < leftEdge.length; i++) {
    const r = rightEdge[i], l = leftEdge[i];
    const sx = l.x - r.x, sz = l.z - r.z;
    const widthSquared = sx * sx + sz * sz;
    // The solver pins open-route ends to mid-road, where the line has no segment to cross.
    if (!(widthSquared > 0) || (!closed && (i === 0 || i === leftEdge.length - 1))) {
      fractions.push(0.5);
      continue;
    }
    if (cursor < 0) cursor = nearestStation(line, r, l);
    const crossing = nearestCrossing(line, r, sx, sz, cursor, closed);
    if (crossing.found < 0) {
      cursor = nearestInWindow(line, r, l, cursor, closed);
      fractions.push(-1);
      continue;
    }
    cursor = crossing.found;
    fractions.push(crossing.t);
  }
  return fractions;
}

