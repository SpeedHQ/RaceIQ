import type { Point } from "./geometry/types";
import type { RacingLinePhase } from "./racing-line-contract";

/**
 * Minimum-curvature racing line inside a track corridor: a closed circuit, or an open
 * point-to-point route whose line starts and finishes on the middle of the road.
 *
 * Each station i is a cross-section from right edge R_i to left edge L_i; the line
 * point is p_i = R_i + t_i (L_i - R_i) with t_i in [0, 1] minus a car margin.
 * Σ‖p_{i-1} - 2p_i + p_{i+1}‖² is quadratic in t, so the problem is a box-constrained
 * QP with a pentadiagonal (cyclic when closed) Hessian, solved by projected Newton whose
 * free subproblems reuse an O(n) banded Cholesky factor, warm-started across passes.
 * On straight road an extra term charges sideways travel, discouraging back-and-forth drift.
 * The second difference only approximates curvature at uniform spacing, so each outer
 * iteration re-stations the corridor at uniform arc length along the previous solution.
 */

export interface MinCurvatureOptions {
  /** Station spacing along the line in metres. */
  spacing?: number;
  /** Distance kept between the car's centre and each track edge in metres. */
  margin?: number;
  /** Re-stationing passes; the first solves on centreline stations. */
  iterations?: number;
  /** False for a point-to-point route; its ends are pinned to the middle of the road. */
  closed?: boolean;
  /** Sideways-travel penalty on straights; defaults to the calibrated values. */
  straightPenalty?: StraightPenalty;
  /** Speed-profile-aware costs added on top of minimum curvature; omitted solves pure minimum curvature. */
  costs?: LineCosts;
}

interface LineCostsBase {
  /** Car whose speed profile drives the costs. */
  limits: VehicleLimits;
  /** Bend cost scales with speed to this power; 4 charges lateral acceleration squared (v²κ)². */
  speedExponent?: number;
  /** Weight on squared step length, so distance travelled costs. */
  lengthWeight?: number;
  /** Charge length only in proportion to unused grip (1 − grip use), leaving grip-limited corners pure minimum curvature. */
  lengthWhereGripSpare?: boolean;
  /** Bend cost × (1 + gain · grip use · km of acceleration that follows), so corners onto long straights favour exit. */
  exitGain?: number;
}

/**
 * Costs driven by the previous pass's speed profile. Grip use is v²|κ| / lateral(v):
 * 1 mid-corner at the limit, near 0 on a straight.
 * exitGainAt, when present, takes precedence over exitGain.
 */
export type LineCosts = LineCostsBase | (LineCostsBase & {
  /** Per-station gain from lap-distance fraction in [0, 1). */
  exitGainAt: (fraction: number) => number;
});

interface StationProfile {
  speed: Float64Array;
  gripUse: Float64Array;
  /** Metres of rising speed ahead of the station. */
  accelerationAhead: Float64Array;
  /** Distance fraction along the line, in [0, 1]. */
  fraction: Float64Array;
}

export interface StraightPenalty {
  /** Weight per metre of sideways travel. */
  weight: number;
  /** Shortest straight run, in metres, that carries the penalty. */
  minLength: number;
  /** Metres after a straight starts that stay free, for the corner-exit drift. */
  skipAfterExit: number;
  /** Metres before a straight ends that stay free, for the next corner's setup move. */
  skipBeforeEntry: number;
}

export interface MinCurvatureLine {
  points: Point[];
  left: Point[];
  right: Point[];
  /** Lateral fraction from right (0) to left (1) edge per station. */
  fractions: Float64Array;
  /** Fractions each station's margin allows (lower ≤ upper); equal where the section is too narrow for both margins. */
  lower: Float64Array;
  upper: Float64Array;
  activeSetIterations: number;
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const lerp = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });

function openLoop(points: Point[]): Point[] {
  return points.length > 1 && distance(points[0], points[points.length - 1]) < 1e-6 ? points.slice(0, -1) : points;
}

function cumulativeLengths(guide: Point[], segments: number, n: number) {
  const cumulative = new Float64Array(segments + 1);
  for (let i = 0; i < segments; i++) cumulative[i + 1] = cumulative[i] + distance(guide[i], guide[(i + 1) % n]);
  return cumulative;
}

function stationFraction(cumulative: Float64Array, segment: number, s: number) {
  const span = cumulative[segment + 1] - cumulative[segment];
  return span > 0 ? Math.min(1, (s - cumulative[segment]) / span) : 0;
}

function fillStationProfile(profile: StationProfile | undefined, out: StationProfile, segment: number, next: number, t: number, k: number) {
  if (!profile) return;
  for (const key of ["speed", "gripUse", "accelerationAhead"] as const) {
    out[key][k] = profile[key][segment] + (profile[key][next] - profile[key][segment]) * t;
  }
}

function restation(left: Point[], right: Point[], guide: Point[], spacing: number, fractions: Float64Array, profile: StationProfile | undefined, closed: boolean) {
  const n = guide.length;
  const segments = closed ? n : n - 1;
  const cumulative = cumulativeLengths(guide, segments, n);
  const length = cumulative[segments];
  const count = Math.max(8, Math.round(length / spacing)) + (closed ? 0 : 1);
  const step = length / (closed ? count : count - 1);
  const outLeft: Point[] = [];
  const outRight: Point[] = [];
  const warmStart = new Float64Array(count);
  const stationProfile: StationProfile | undefined = profile && {
    speed: new Float64Array(count),
    gripUse: new Float64Array(count),
    accelerationAhead: new Float64Array(count),
    fraction: new Float64Array(count),
  };
  let segment = 0;
  for (let k = 0; k < count; k++) {
    const s = Math.min(k * step, length);
    while (segment < segments - 1 && cumulative[segment + 1] < s) segment++;
    const t = stationFraction(cumulative, segment, s);
    const next = (segment + 1) % n;
    outLeft.push(lerp(left[segment], left[next], t));
    outRight.push(lerp(right[segment], right[next], t));
    warmStart[k] = fractions[segment] + (fractions[next] - fractions[segment]) * t;
    if (stationProfile) {
      fillStationProfile(profile, stationProfile, segment, next, t, k);
      stationProfile.fraction[k] = length > 0 ? s / length : 0;
    }
  }
  return { left: outLeft, right: outRight, warmStart, profile: stationProfile };
}

/** Cyclic pentadiagonal SPD matrix factored as band rows plus two dense tail rows. */
class CyclicPentaCholesky {
  private readonly n: number;
  private readonly band: Float64Array;
  private readonly tail: [Float64Array, Float64Array];

  constructor(n: number, entry: (i: number, j: number) => number) {
    this.n = n;
    this.band = new Float64Array(n * 3);
    this.tail = [new Float64Array(n), new Float64Array(n)];
    for (let i = 0; i < n; i++) {
      for (let j = this.rowStart(i); j <= i; j++) {
        let sum = entry(i, j);
        for (let p = this.rowStart(j); p < j; p++) sum -= this.get(i, p) * this.get(j, p);
        if (j === i) {
          if (!(sum > 0)) throw new Error(`racing-line QP matrix not positive definite at ${i}`);
          this.set(i, i, Math.sqrt(sum));
        } else {
          this.set(i, j, sum / this.get(j, j));
        }
      }
    }
  }

  private isTail(i: number) { return i >= this.n - 2; }
  private rowStart(i: number) { return this.isTail(i) ? 0 : Math.max(0, i - 2); }

  private get(i: number, j: number): number {
    if (this.isTail(i)) return this.tail[i - (this.n - 2)][j];
    return j <= i && i - j <= 2 ? this.band[i * 3 + j - i + 2] : 0;
  }

  private set(i: number, j: number, value: number) {
    if (this.isTail(i)) this.tail[i - (this.n - 2)][j] = value;
    else this.band[i * 3 + j - i + 2] = value;
  }

  solve(rhs: Float64Array, out: Float64Array) {
    const n = this.n;
    for (let i = 0; i < n; i++) {
      let sum = rhs[i];
      for (let p = this.rowStart(i); p < i; p++) sum -= this.get(i, p) * out[p];
      out[i] = sum / this.get(i, i);
    }
    for (let j = n - 1; j >= 0; j--) {
      let sum = out[j];
      for (let i = j + 1; i <= Math.min(j + 2, n - 3); i++) sum -= this.get(i, j) * out[i];
      for (let i = Math.max(j + 1, n - 2); i < n; i++) sum -= this.get(i, j) * out[i];
      out[j] = sum / this.get(j, j);
    }
  }
}

function crossSectionSine(edge: Point[], prev: number, next: number, dx: number, dz: number, width: number) {
  const tx = edge[next].x - edge[prev].x, tz = edge[next].z - edge[prev].z;
  const length = Math.hypot(tx, tz);
  return width > 0 && length > 0 ? Math.max(0.2, Math.abs(dx * tz - dz * tx) / (width * length)) : 1;
}

function stationBounds(left: Point[], right: Point[], margin: number, closed: boolean) {
  const n = left.length;
  const dx = new Float64Array(n), dz = new Float64Array(n);
  const lower = new Float64Array(n), upper = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    dx[i] = left[i].x - right[i].x;
    dz[i] = left[i].z - right[i].z;
    const width = Math.hypot(dx[i], dz[i]);
    if (!(width > 0) || !Number.isFinite(width) || isEndStation(i, n, closed)) {
      lower[i] = upper[i] = 0.5;
      continue;
    }
    const prev = closed ? (i - 1 + n) % n : Math.max(0, i - 1), next = closed ? (i + 1) % n : Math.min(n - 1, i + 1);
    // Clearance is the distance to the edge polyline, not along the cross-section:
    // a section crossing an edge at angle θ needs margin / sin θ of travel.
    const slackRight = margin / (width * crossSectionSine(right, prev, next, dx[i], dz[i], width));
    const slackLeft = margin / (width * crossSectionSine(left, prev, next, dx[i], dz[i], width));
    if (slackRight + slackLeft >= 1) {
      lower[i] = upper[i] = slackRight / (slackRight + slackLeft);
    } else {
      lower[i] = slackRight;
      upper[i] = 1 - slackLeft;
    }
  }
  return { dx, dz, lower, upper };
}

const isEndStation = (i: number, n: number, closed: boolean) => !closed && (i === 0 || i === n - 1);

// Row i of the second-difference operator touches columns i-1, i, i+1 with
// coefficient vectors d_{i-1}, -2 d_i, d_{i+1}; H = AᵀA, f = Aᵀa.
function normalEquations(right: Point[], dx: Float64Array, dz: Float64Array, rowWeight: Float64Array | undefined, closed: boolean) {
  const n = right.length;
  const hessian = new Float64Array(n * 5);
  const linear = new Float64Array(n);
  const offsets = [-1, 0, 1];
  const weights = [1, -2, 1];
  for (let i = 0; i < n; i++) {
    if (isEndStation(i, n, closed)) continue;
    const cols = offsets.map((o) => (i + o + n) % n);
    const ax = right[cols[0]].x - 2 * right[i].x + right[cols[2]].x;
    const az = right[cols[0]].z - 2 * right[i].z + right[cols[2]].z;
    const w = rowWeight ? rowWeight[i] : 1;
    for (let a = 0; a < 3; a++) {
      const ja = cols[a];
      const cax = w * weights[a] * dx[ja], caz = w * weights[a] * dz[ja];
      linear[ja] += cax * ax + caz * az;
      for (let b = 0; b < 3; b++) {
        const jb = cols[b];
        hessian[ja * 5 + offsets[b] - offsets[a] + 2] += cax * weights[b] * dx[jb] + caz * weights[b] * dz[jb];
      }
    }
  }
  return { hessian, linear };
}

interface BoxQp {
  n: number;
  closed: boolean;
  hessian: Float64Array;
  linear: Float64Array;
  lower: Float64Array;
  upper: Float64Array;
  diagonalMean: number;
  ridge: number;
  x: Float64Array;
  state: Int8Array;
  rhs: Float64Array;
  gradient: Float64Array;
}

function clampToBox(x: Float64Array, lower: Float64Array, upper: Float64Array) {
  for (let i = 0; i < x.length; i++) x[i] = Math.min(upper[i], Math.max(lower[i], x[i]));
}

function fillGradient({ n, hessian, linear, x, gradient }: BoxQp) {
  for (let i = 0; i < n; i++) {
    let g = linear[i];
    for (let o = -2; o <= 2; o++) g += hessian[i * 5 + o + 2] * x[(i + o + n) % n];
    gradient[i] = g;
  }
}

function reducedEntry({ n, closed, hessian, ridge, state }: BoxQp, i: number, j: number) {
  if (state[i] !== 0 || state[j] !== 0) return i === j ? 1 : 0;
  let offset = closed ? (j - i + n) % n : j - i;
  if (closed && offset > n / 2) offset -= n;
  if (Math.abs(offset) > 2) return 0;
  return hessian[i * 5 + offset + 2] + (offset === 0 ? ridge : 0);
}

function quadraticValue({ n, hessian, linear }: BoxQp, x: Float64Array) {
  let value = 0;
  for (let i = 0; i < n; i++) {
    let row = 0;
    for (let o = -2; o <= 2; o++) row += hessian[i * 5 + o + 2] * x[(i + o + n) % n];
    value += x[i] * (row / 2 + linear[i]);
  }
  return value;
}

// Projected Newton (Bertsekas): stations at a bound whose gradient pushes outward stay
// pinned, the rest take a Newton step on the cyclic banded factor, and an Armijo
// search along the projected path keeps every step a strict descent so it converges.
function stationarityOf({ n, x, lower, upper, gradient, diagonalMean }: BoxQp) {
  let stationarity = 0;
  for (let i = 0; i < n; i++) stationarity = Math.max(stationarity, Math.abs(Math.min(upper[i], Math.max(lower[i], x[i] - gradient[i] / diagonalMean)) - x[i]));
  return stationarity;
}

function pinActiveBounds({ n, x, lower, upper, gradient, state, rhs }: BoxQp, slack: number) {
  for (let i = 0; i < n; i++) {
    const atLower = x[i] <= lower[i] + slack && gradient[i] > 0;
    const atUpper = x[i] >= upper[i] - slack && gradient[i] < 0;
    state[i] = atLower ? -1 : atUpper ? 1 : 0;
    rhs[i] = state[i] === 0 ? -gradient[i] : 0;
  }
}

function projectStep({ n, x, lower, upper, gradient }: BoxQp, step: Float64Array, alpha: number, trial: Float64Array) {
  let expected = 0;
  for (let i = 0; i < n; i++) {
    trial[i] = Math.min(upper[i], Math.max(lower[i], x[i] + alpha * step[i]));
    expected += gradient[i] * (x[i] - trial[i]);
  }
  return expected;
}

function armijoSearch(qp: BoxQp, step: Float64Array, trial: Float64Array) {
  const base = quadraticValue(qp, qp.x);
  for (let alpha = 1, k = 0; k < 40; k++, alpha /= 2) {
    const expected = projectStep(qp, step, alpha, trial);
    if (base - quadraticValue(qp, trial) >= 1e-4 * expected) return;
  }
}

// Projected Newton (Bertsekas): stations at a bound whose gradient pushes outward stay
// pinned, the rest take a Newton step on the cyclic banded factor, and an Armijo
// search along the projected path keeps every step a strict descent so it converges.
function solveBoxQp(qp: BoxQp) {
  const { n, x, lower, upper, gradient, state, rhs, diagonalMean } = qp;
  const step = new Float64Array(n), trial = new Float64Array(n);
  clampToBox(x, lower, upper);
  let iterations = 0;
  for (; iterations < 200; iterations++) {
    fillGradient(qp);
    const stationarity = stationarityOf(qp);
    if (stationarity < 1e-9) break;
    pinActiveBounds(qp, Math.min(1e-3, stationarity));
    new CyclicPentaCholesky(n, (i, j) => reducedEntry(qp, i, j)).solve(rhs, step);
    for (let i = 0; i < n; i++) if (state[i] !== 0) step[i] = -gradient[i] / diagonalMean;
    armijoSearch(qp, step, trial);
    x.set(trial);
  }
  return iterations;
}

function rawSpacing(edge: Point[], closed: boolean) {
  let length = 0;
  for (let i = 0; i < edge.length - (closed ? 0 : 1); i++) length += distance(edge[i], edge[(i + 1) % edge.length]);
  return length / edge.length;
}

interface EdgeProbe {
  edge: Point[];
  hints: Int32Array;
  reach: number;
  wrap(k: number): number;
}

function nearestRawIndex(edge: Point[], wrap: (k: number) => number, point: Point, from: number, to: number) {
  let best = Infinity, index = 0;
  for (let k = from; k <= to; k++) {
    const candidate = wrap(k);
    const d = distance(point, edge[candidate]);
    if (d < best) { best = d; index = candidate; }
  }
  return index;
}

function edgeProbe(edge: Point[], stations: Point[], wrap: (k: number) => number, rawCount: number, closed: boolean): EdgeProbe {
  const spacing = Math.max(rawSpacing(edge, closed), 1e-6);
  const step = Math.ceil(10 / spacing) + 3;
  const hints = new Int32Array(stations.length);
  hints[0] = nearestRawIndex(edge, wrap, stations[0], 0, rawCount - 1);
  for (let i = 1; i < stations.length; i++) hints[i] = nearestRawIndex(edge, wrap, stations[i], hints[i - 1] - 3, hints[i - 1] + step);
  return { edge, hints, reach: Math.ceil(30 / spacing) + 2, wrap };
}

function edgeClearance(point: Point, probe: EdgeProbe, i: number, dxi: number, dzi: number, width: number) {
  const hint = probe.hints[i];
  let best = Infinity, bestSine = 1;
  for (let o = -probe.reach; o < probe.reach; o++) {
    const a = probe.edge[probe.wrap(hint + o)], b = probe.edge[probe.wrap(hint + o + 1)];
    const vx = b.x - a.x, vz = b.z - a.z;
    const lengthSquared = vx * vx + vz * vz;
    const t = lengthSquared > 0 ? Math.min(1, Math.max(0, ((point.x - a.x) * vx + (point.z - a.z) * vz) / lengthSquared)) : 0;
    const h = Math.hypot(point.x - a.x - t * vx, point.z - a.z - t * vz);
    if (h < best) {
      best = h;
      const length = Math.sqrt(lengthSquared);
      bestSine = length > 0 && width > 0 ? Math.abs(dxi * vz - dzi * vx) / (width * length) : 1;
    }
  }
  return { distance: best, sine: bestSine };
}

function clearanceShift(shortfall: number, width: number, sine: number) {
  return shortfall > 1e-3 ? (shortfall * 1.2) / (width * Math.max(0.15, sine)) : 0;
}

// A folded or pinched game edge can demand more clearance than the cross-section has;
// the station's own margin box stays the hard limit so the line never leaves the road.
function tightenForClearance(qp: BoxQp, right: Point[], left: Point[], dx: Float64Array, dz: Float64Array, margin: number, rightProbe: EdgeProbe, leftProbe: EdgeProbe, roadLower: Float64Array, roadUpper: Float64Array) {
  const { n, lower, upper, x } = qp;
  let tightened = false;
  for (let i = 0; i < n; i++) {
    if (upper[i] - lower[i] <= 0) continue;
    const point = lerp(right[i], left[i], x[i]);
    const width = Math.hypot(dx[i], dz[i]);
    const nearRight = edgeClearance(point, rightProbe, i, dx[i], dz[i], width), nearLeft = edgeClearance(point, leftProbe, i, dx[i], dz[i], width);
    const raiseLower = clearanceShift(margin - nearRight.distance, width, nearRight.sine);
    const dropUpper = clearanceShift(margin - nearLeft.distance, width, nearLeft.sine);
    const nextLower = Math.min(lower[i] + raiseLower, roadUpper[i]);
    const nextUpper = Math.max(upper[i] - dropUpper, roadLower[i]);
    if (nextLower !== lower[i] || nextUpper !== upper[i]) tightened = true;
    lower[i] = nextLower;
    upper[i] = nextUpper;
    if (lower[i] > upper[i]) lower[i] = upper[i] = (lower[i] + upper[i]) / 2;
  }
  return tightened;
}

/** Centreline radius above which a stretch counts as straight road. */
const STRAIGHT_RADIUS = 1500;
/** Stations either side of a station over which its heading change is measured. */
const STRAIGHT_SPAN = 10;
/**
 * Shorter links between corners need their full crossing; drift towards the next apex
 * only shows on long straights. Heavier weights stall real side-to-side crossings mid-road.
 * Calibrated against the games' own lines with `bun run tracks:racing-line-compare --sweep`.
 */
export const DEFAULT_STRAIGHT_PENALTY: StraightPenalty = { weight: 0.0005, minLength: 250, skipAfterExit: 0, skipBeforeEntry: 0 };
/** Smoothing in metres of the reweighted |Δoffset| approximation. */
const STRAIGHT_LATERAL_SMOOTHING = 0.05;

function straightStations(left: Point[], right: Point[], closed: boolean) {
  const n = left.length;
  const mid = right.map((p, i) => lerp(p, left[i], 0.5));
  const at = (k: number) => (closed ? ((k % n) + n) % n : Math.max(0, Math.min(n - 1, k)));
  const heading = (k: number) => Math.atan2(mid[at(k + 1)].z - mid[at(k)].z, mid[at(k + 1)].x - mid[at(k)].x);
  return Array.from({ length: n }, (_, k) => {
    let arc = 0;
    for (let m = k - STRAIGHT_SPAN; m < k + STRAIGHT_SPAN; m++) arc += distance(mid[at(m)], mid[at(m + 1)]);
    const turn = heading(k + STRAIGHT_SPAN) - heading(k - STRAIGHT_SPAN);
    return Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) * STRAIGHT_RADIUS < arc;
  });
}

function straightRunEnd(straight: readonly boolean[], first: number, start: number, n: number) {
  let end = start + 1;
  while (end < n && straight[(first + end) % n]) end++;
  return end;
}

function distanceRun(mid: (index: number) => Point, start: number, end: number) {
  const along = new Float64Array(end - start);
  for (let m = start + 1; m < end; m++) along[m - start] = along[m - start - 1] + distance(mid(m - 1), mid(m));
  return along;
}

function penaliseStraightRun(penalised: boolean[], first: number, n: number, start: number, end: number, minLength: number, skipAfterExit: number, skipBeforeEntry: number, mid: (index: number) => Point) {
  const along = distanceRun(mid, start, end);
  const length = along[end - start - 1];
  if (length < minLength) return;
  for (let m = start; m < end; m++) {
    if (along[m - start] >= skipAfterExit && length - along[m - start] >= skipBeforeEntry) penalised[(first + m) % n] = true;
  }
}

function penalisedStraights(left: Point[], right: Point[], closed: boolean, { minLength, skipAfterExit, skipBeforeEntry }: StraightPenalty) {
  const n = left.length;
  const straight = straightStations(left, right, closed);
  const first = closed ? straight.indexOf(false) : 0;
  if (first < 0) return straight;
  const penalised = new Array<boolean>(n).fill(false);
  const mid = (k: number) => lerp(right[(first + k) % n], left[(first + k) % n], 0.5);
  for (let k = 0; k < n;) {
    if (!straight[(first + k) % n]) { k++; continue; }
    const end = straightRunEnd(straight, first, k, n);
    penaliseStraightRun(penalised, first, n, k, end, minLength, skipAfterExit, skipBeforeEntry, mid);
    k = end;
  }
  return penalised;
}

// Minimum curvature alone spends a near-free 2 km radius crossing a straight and
// coming back. Charging the sideways travel between straight stations (in metres,
// reweighted around the previous pass to approximate |Δoffset|) keeps one move.
function addStraightLateralPenalty(hessian: Float64Array, linear: Float64Array, left: Point[], right: Point[], dx: Float64Array, dz: Float64Array, warmStart: Float64Array, closed: boolean, penalty: StraightPenalty) {
  const n = left.length;
  if (penalty.weight <= 0) return;
  const penalised = penalisedStraights(left, right, closed, penalty);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const j = (i + 1) % n;
    if (!penalised[i] || !penalised[j]) continue;
    const wi = Math.hypot(dx[i], dz[i]), wj = Math.hypot(dx[j], dz[j]);
    const shift = 0.5 * (wi - wj);
    const c = penalty.weight / (Math.abs(wj * warmStart[j] - wi * warmStart[i] + shift) + STRAIGHT_LATERAL_SMOOTHING);
    hessian[i * 5 + 2] += c * wi * wi;
    hessian[j * 5 + 2] += c * wj * wj;
    hessian[i * 5 + 3] -= c * wi * wj;
    hessian[j * 5 + 1] -= c * wi * wj;
    linear[i] -= c * shift * wi;
    linear[j] += c * shift * wj;
  }
}

function rawStationIndex(k: number, rawCount: number, closed: boolean) {
  return closed ? ((k % rawCount) + rawCount) % rawCount : Math.min(rawCount - 1, Math.max(0, k));
}

function refineClearance(qp: BoxQp, x: Float64Array, lower: Float64Array, upper: Float64Array, right: Point[], left: Point[], dx: Float64Array, dz: Float64Array, margin: number, rightProbe: ReturnType<typeof edgeProbe>, leftProbe: ReturnType<typeof edgeProbe>, roadLower: Float64Array, roadUpper: Float64Array) {
  let iterations = 0;
  for (let round = 0; round < 12; round++) {
    if (!tightenForClearance(qp, right, left, dx, dz, margin, rightProbe, leftProbe, roadLower, roadUpper)) break;
    clampToBox(x, lower, upper);
    iterations += solveBoxQp(qp);
  }
  return iterations;
}

function bendWeightsFor(profile: StationProfile | undefined, costs: LineCosts | undefined) {
  return profile && costs ? bendWeights(profile, costs) : undefined;
}

function addLengthCostWhenRequested(hessian: Float64Array, linear: Float64Array, right: Point[], dx: Float64Array, dz: Float64Array, closed: boolean, profile: StationProfile | undefined, costs: LineCosts | undefined) {
  if (!costs?.lengthWeight) return;
  addLengthCost(hessian, linear, right, dx, dz, closed, costs.lengthWeight, costs.lengthWhereGripSpare ? profile?.gripUse : undefined);
}

function solveStations(left: Point[], right: Point[], margin: number, warmStart: Float64Array, profile: StationProfile | undefined, costs: LineCosts | undefined, rawLeft: Point[], rawRight: Point[], enforceClearance: boolean, closed: boolean, penalty: StraightPenalty) {
  const n = left.length;
  const { dx, dz, lower, upper } = stationBounds(left, right, margin, closed);
  const { hessian, linear } = normalEquations(right, dx, dz, bendWeightsFor(profile, costs), closed);
  const roadLower = lower.slice(), roadUpper = upper.slice();
  addStraightLateralPenalty(hessian, linear, left, right, dx, dz, warmStart, closed, penalty);
  addLengthCostWhenRequested(hessian, linear, right, dx, dz, closed, profile, costs);

  let diagonalMean = 0;
  for (let i = 0; i < n; i++) diagonalMean += hessian[i * 5 + 2] / n;
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = Math.min(upper[i], Math.max(lower[i], warmStart[i]));
  const qp: BoxQp = {
    n, closed, hessian, linear, lower, upper, diagonalMean, ridge: diagonalMean * 1e-7, x,
    state: new Int8Array(n), rhs: new Float64Array(n), gradient: new Float64Array(n),
  };

  const rawCount = rawLeft.length;
  const wrap = (k: number) => rawStationIndex(k, rawCount, closed);
  const leftProbe = edgeProbe(rawLeft, left, wrap, rawCount, closed);
  const rightProbe = edgeProbe(rawRight, right, wrap, rawCount, closed);
  // The per-station slack assumes a straight edge; tighten any station whose true
  // distance to an edge polyline still falls short and re-solve from the last answer.
  let iterations = solveBoxQp(qp);
  if (enforceClearance) iterations += refineClearance(qp, x, lower, upper, right, left, dx, dz, margin, rightProbe, leftProbe, roadLower, roadUpper);
  return { fractions: x, lower: roadLower, upper: roadUpper, iterations };
}

function stationProfile(line: Point[], limits: VehicleLimits): StationProfile {
  const { speed, curvature, distance: along, length } = speedProfile(line, limits);
  const n = speed.length;
  const gripUse = speed.map((v, i) => Math.min(1, (v * v * Math.abs(curvature[i])) / limits.lateral(v)));
  const accelerationAhead = new Float64Array(n);
  for (let k = 2 * n - 1; k >= 0; k--) {
    const i = k % n, j = (i + 1) % n;
    const step = j === 0 ? length - along[i] : along[j] - along[i];
    accelerationAhead[i] = speed[j] > speed[i] ? step + accelerationAhead[j] : 0;
  }
  return { speed, gripUse, accelerationAhead, fraction: along.map((d) => (length > 0 ? d / length : 0)) };
}

// Speed weights are normalised to mean 1 so the straight penalty and solver ridge keep their scale.
function bendWeights({ speed, gripUse, accelerationAhead, fraction }: StationProfile, costs: LineCosts) {
  const { speedExponent = 0, exitGain = 0 } = costs;
  const exitGainAt = "exitGainAt" in costs ? costs.exitGainAt : undefined;
  const weights = speed.map((v) => v ** speedExponent);
  const mean = weights.reduce((sum, w) => sum + w, 0) / weights.length;
  const gains = new Float64Array(weights.length);
  for (let i = 0; i < gains.length; i++) gains[i] = exitGainAt ? exitGainAt(fraction[i]) : exitGain;
  for (let i = 0; i < weights.length; i++) weights[i] = (weights[i] / mean) * (1 + (gains[i] * gripUse[i] * accelerationAhead[i]) / 1000);
  return weights;
}

// Squared step |P_{i+1} − P_i|² with P_i = R_i + x_i d_i, optionally scaled by the grip
// left unused at the step so only power- or braking-limited road pays for distance.
function addLengthCost(hessian: Float64Array, linear: Float64Array, right: Point[], dx: Float64Array, dz: Float64Array, closed: boolean, weight: number, gripUse: Float64Array | undefined) {
  const n = right.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const j = (i + 1) % n;
    const c = weight * (gripUse ? 1 - (gripUse[i] + gripUse[j]) / 2 : 1);
    if (c <= 0) continue;
    const ux = right[j].x - right[i].x, uz = right[j].z - right[i].z;
    const dij = dx[i] * dx[j] + dz[i] * dz[j];
    hessian[i * 5 + 2] += c * (dx[i] * dx[i] + dz[i] * dz[i]);
    hessian[j * 5 + 2] += c * (dx[j] * dx[j] + dz[j] * dz[j]);
    hessian[i * 5 + 3] -= c * dij;
    hessian[j * 5 + 1] -= c * dij;
    linear[i] -= c * (ux * dx[i] + uz * dz[i]);
    linear[j] += c * (ux * dx[j] + uz * dz[j]);
  }
}

/** Maximum stations before the default 3 m spacing relaxes to 5 m. */
const MAX_STATIONS_AT_FINE_SPACING = 6000;

// Jittery edge sampling can place a cross-section behind its predecessor; a folded
// station sequence makes any line through it backtrack, so keep only stations that
// lie between the last kept one and the road a few stations ahead.
export function forwardStations(left: Point[], right: Point[], closed: boolean) {
  const n = left.length;
  const mid = left.map((p, i) => lerp(p, right[i], 0.5));
  const keep = [0];
  for (let i = 1; i < n; i++) {
    const ahead = mid[closed ? (i + 3) % n : Math.min(n - 1, i + 3)];
    const last = mid[keep[keep.length - 1]];
    const dirX = ahead.x - last.x, dirZ = ahead.z - last.z;
    const behind = (mid[i].x - last.x) * dirX + (mid[i].z - last.z) * dirZ <= 0;
    const beyond = (ahead.x - mid[i].x) * dirX + (ahead.z - mid[i].z) * dirZ < 0;
    if (!behind && !beyond) keep.push(i);
  }
  return { left: keep.map((i) => left[i]), right: keep.map((i) => right[i]) };
}

export function minimumCurvatureLine(leftEdge: Point[], rightEdge: Point[], options: MinCurvatureOptions = {}): MinCurvatureLine {
  const { margin = 1.2, iterations = 5, closed = true, straightPenalty = DEFAULT_STRAIGHT_PENALTY, costs } = options;
  let { spacing = 3 } = options;
  const leftOpen = closed ? openLoop(leftEdge) : leftEdge, rightOpen = closed ? openLoop(rightEdge) : rightEdge;
  if (leftOpen.length !== rightOpen.length) throw new Error("racing-line corridor edges must be paired station-for-station");
  const { left: leftRaw, right: rightRaw } = forwardStations(leftOpen, rightOpen, closed);
  let guide = leftRaw.map((p, i) => lerp(p, rightRaw[i], 0.5));
  let perimeter = 0;
  for (let i = 0; i < guide.length - (closed ? 0 : 1); i++) perimeter += distance(guide[i], guide[(i + 1) % guide.length]);
  if (perimeter / spacing > MAX_STATIONS_AT_FINE_SPACING) spacing = Math.max(spacing, 5);
  let result: MinCurvatureLine | undefined;
  let left = leftRaw, right = rightRaw;
  let fractions = new Float64Array(left.length).fill(0.5);
  let profile: StationProfile | undefined;
  const passes = Math.max(1, iterations);
  for (let pass = 0; pass < passes; pass++) {
    const stationed = restation(left, right, guide, spacing, fractions, profile, closed);
    ({ left, right } = stationed);
    const solved = solveStations(left, right, margin, stationed.warmStart, stationed.profile, costs, leftRaw, rightRaw, pass === passes - 1, closed, straightPenalty);
    fractions = solved.fractions;
    guide = right.map((p, i) => lerp(p, left[i], fractions[i]));
    if (costs) profile = stationProfile(guide, costs.limits);
    result = { points: guide, left, right, fractions, lower: solved.lower, upper: solved.upper, activeSetIterations: solved.iterations };
  }
  return result!;
}

/** Acceleration limits in m/s², each a function of speed in m/s (aero, power). */
export interface VehicleLimits {
  lateral(speed: number): number;
  braking(speed: number): number;
  drive(speed: number): number;
  topSpeed: number;
}

/** Roughly GT3: ~1.5 g cornering, 1.4 g braking, ~300 W/kg up to 7 m/s² traction. */
export const GT3_LIMITS: VehicleLimits = {
  lateral: () => 15,
  braking: () => 14,
  drive: (speed) => Math.min(7, 300 / Math.max(speed, 1)),
  topSpeed: 75,
};

function curvatureAt(a: Point, b: Point, c: Point) {
  const cross = (b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x);
  const denominator = distance(a, b) * distance(b, c) * distance(a, c);
  return denominator > 0 ? (2 * cross) / denominator : 0;
}

export interface SpeedProfile {
  speed: Float64Array;
  curvature: Float64Array;
  /** Distance from station 0 in metres. */
  distance: Float64Array;
  length: number;
  lapTime: number;
}

/**
 * Quasi-steady-state speed profile on a closed line with a friction ellipse.
 * Curvature uses a ±`stencil` metre chord so sample jitter on recorded or
 * hand-traced lines does not read as kinks. Forward acceleration is limited by
 * the smaller of engine drive and spare longitudinal tyre grip.
 */
export function speedProfile(line: Point[], limits: VehicleLimits = GT3_LIMITS, stencil = 6): SpeedProfile {
  const points = openLoop(line);
  const n = points.length;
  const curvature = new Float64Array(n), step = new Float64Array(n), speed = new Float64Array(n), along = new Float64Array(n);
  let length = 0;
  for (let i = 0; i < n; i++) {
    along[i] = length;
    step[i] = distance(points[i], points[(i + 1) % n]);
    length += step[i];
  }
  const reach = Math.max(1, Math.round((stencil * n) / length));
  let start = 0;
  for (let i = 0; i < n; i++) {
    curvature[i] = curvatureAt(points[(i - reach + n) % n], points[i], points[(i + reach) % n]);
    const k = Math.max(Math.abs(curvature[i]), 1e-9);
    // Lateral grip rises with speed (aero), so v = √(a_y(v)/κ) is a fixed point.
    let v = limits.topSpeed;
    for (let iteration = 0; iteration < 8; iteration++) v = Math.min(limits.topSpeed, Math.sqrt(limits.lateral(v) / k));
    speed[i] = v;
    if (speed[i] < speed[start]) start = i;
  }
  const remaining = (v: number, i: number) => Math.sqrt(Math.max(0, 1 - ((v * v * Math.abs(curvature[i])) / limits.lateral(v)) ** 2));
  for (let k = 0; k < 2 * n; k++) {
    const i = (start + k) % n, j = (i + 1) % n;
    const v = speed[i];
    const acceleration = Math.min(limits.drive(v), limits.braking(v) * remaining(v, i));
    speed[j] = Math.min(speed[j], Math.sqrt(v ** 2 + 2 * step[i] * acceleration));
  }
  for (let k = 0; k < 2 * n; k++) {
    const j = (start - k + 2 * n) % n, i = (j - 1 + n) % n;
    speed[i] = Math.min(speed[i], Math.sqrt(speed[j] ** 2 + 2 * step[i] * limits.braking(speed[j]) * remaining(speed[j], j)));
  }
  let lapTime = 0;
  for (let i = 0; i < n; i++) lapTime += (2 * step[i]) / (speed[i] + speed[(i + 1) % n]);
  return { speed, curvature, distance: along, length, lapTime };
}

export interface CornerTargets {
  /** Station indices into the profiled line. */
  brakeIndex: number;
  apexIndex: number;
  fullThrottleIndex: number;
  /** Distances along the line in metres. */
  brakeAt: number;
  apexAt: number;
  fullThrottleAt: number;
  entrySpeed: number;
  apexSpeed: number;
}

interface ProfileWalker {
  n: number;
  next(i: number): number;
  step(i: number): number;
  decelerating(i: number): boolean;
}

function profileWalker(profile: SpeedProfile): ProfileWalker {
  const { speed, distance: along, length } = profile;
  const n = speed.length;
  return {
    n,
    next: (i: number) => (i + 1) % n,
    step: (i: number) => (i === n - 1 ? length - along[i] : along[i + 1] - along[i]),
    decelerating: (i: number) => speed[(i + 1) % n] < speed[i] - 1e-6,
  };
}

function fullThrottleFrom(profile: SpeedProfile, walker: ProfileWalker, limits: VehicleLimits, apex: number) {
  const { speed } = profile;
  let full = apex;
  for (let guard = 0; guard < walker.n; guard++) {
    const v = speed[full];
    const acceleration = (speed[walker.next(full)] ** 2 - v * v) / (2 * walker.step(full));
    if (acceleration >= 0.9 * limits.drive(v) || v >= limits.topSpeed - 0.5 || walker.decelerating(full)) break;
    full = walker.next(full);
  }
  return full;
}

function absorbIntoPrevious(previous: CornerTargets, profile: SpeedProfile, apex: number, full: number) {
  if (profile.speed[apex] < previous.apexSpeed) {
    Object.assign(previous, { apexIndex: apex, apexAt: profile.distance[apex], apexSpeed: profile.speed[apex] });
  }
  Object.assign(previous, { fullThrottleIndex: full, fullThrottleAt: profile.distance[full] });
}

/**
 * Brake point, minimum speed and full-throttle point for every braking zone that
 * sheds at least `minimumDrop` m/s. Full throttle is the first station after the
 * apex where acceleration reaches 90% of the drive limit, i.e. the friction
 * ellipse no longer holds the car back. Zones linked without reaching full
 * throttle, or in which the car never regains `minimumDrop` of speed from the
 * previous apex (chicanes, esses, hairpin complexes), form one complex: first
 * brake point, slowest apex, last full-throttle point. Ordered from the start line.
 */
export function cornerTargets(profile: SpeedProfile, limits: VehicleLimits, minimumDrop = 3): CornerTargets[] {
  const { speed, distance: along } = profile;
  const walker = profileWalker(profile);
  const { n, next, decelerating } = walker;
  let origin = 0;
  while (origin < n && decelerating(origin)) origin++;
  const targets: CornerTargets[] = [];
  for (let k = 0; k < n; k++) {
    const i = (origin + k) % n;
    if (!decelerating(i) || decelerating((i - 1 + n) % n)) continue;
    let apex = i;
    while (decelerating(apex)) apex = next(apex);
    if (speed[i] - speed[apex] < minimumDrop) continue;
    const full = fullThrottleFrom(profile, walker, limits, apex);
    const previous = targets.at(-1);
    if (previous && (previous.fullThrottleIndex === i || speed[i] - previous.apexSpeed < minimumDrop)) {
      absorbIntoPrevious(previous, profile, apex, full);
      continue;
    }
    targets.push({
      brakeIndex: i, apexIndex: apex, fullThrottleIndex: full,
      brakeAt: along[i], apexAt: along[apex], fullThrottleAt: along[full],
      entrySpeed: speed[i], apexSpeed: speed[apex],
    });
  }
  return targets.sort((a, b) => a.brakeAt - b.brakeAt);
}


/** Per-station driving phase around each corner target; `full` outside any corner complex. */
export function linePhases(profile: SpeedProfile, targets: readonly CornerTargets[]): RacingLinePhase[] {
  const n = profile.speed.length;
  const phases = new Array<RacingLinePhase>(n).fill("full");
  const fill = (from: number, to: number, phase: RacingLinePhase) => {
    const count = (to - from + n) % n;
    for (let k = 0; k < count; k++) phases[(from + k) % n] = phase;
  };
  for (const target of targets) {
    fill(target.brakeIndex, target.apexIndex, "brake");
    if (target.fullThrottleIndex !== target.apexIndex) fill(target.apexIndex + 1, target.fullThrottleIndex, "throttle");
    phases[target.apexIndex] = "corner";
  }
  return phases;
}
