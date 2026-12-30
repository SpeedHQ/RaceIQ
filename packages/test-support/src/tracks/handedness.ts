import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

interface PlanPoint {
  x: number;
  z: number;
}

/** Screen frame: X right, Z down. Clockwise is what a viewer of the drawn map sees. */
export type DrawnDirection = "CW" | "CCW";
type TurnSide = "left" | "right";

const PACKAGES_DIR = resolve(import.meta.dir, "../../..");

function closedSegmentCount(line: readonly PlanPoint[]): number {
  const first = line[0];
  const last = line[line.length - 1];
  return first && last && first.x === last.x && first.z === last.z ? line.length - 1 : line.length;
}

/** Shoelace sum over the implicitly closed polyline. Positive = clockwise with Z down. */
function signedArea(line: readonly PlanPoint[]): number {
  const count = closedSegmentCount(line);
  let sum = 0;
  for (let index = 0; index < count; index++) {
    const a = line[index]!;
    const b = line[(index + 1) % count]!;
    sum += a.x * b.z - b.x * a.z;
  }
  return sum / 2;
}

/** Direction the polyline's own point order draws, without any telemetry. */
export function drawnDirectionFromPointOrder(line: readonly PlanPoint[]): DrawnDirection | null {
  const area = signedArea(line);
  if (area === 0 || !Number.isFinite(area)) return null;
  return area > 0 ? "CW" : "CCW";
}

function nearestVertexIndex(point: PlanPoint, line: readonly PlanPoint[], count: number): number {
  let best = 0;
  let bestSquared = Infinity;
  for (let index = 0; index < count; index++) {
    const dx = line[index]!.x - point.x;
    const dz = line[index]!.z - point.z;
    const squared = dx * dx + dz * dz;
    if (squared < bestSquared) {
      bestSquared = squared;
      best = index;
    }
  }
  return best;
}

/**
 * +1 when the telemetry advances along increasing centerline indices, -1 when it runs against
 * them, 0 when it does not move. Sums wrap-aware nearest-vertex index deltas, so partial laps
 * and a start/finish seam crossing both work.
 */
export function traversalSign(line: readonly PlanPoint[], telemetryTrace: readonly PlanPoint[]): 1 | -1 | 0 {
  const count = closedSegmentCount(line);
  if (count < 3 || telemetryTrace.length < 2) return 0;
  let total = 0;
  let previous = nearestVertexIndex(telemetryTrace[0]!, line, count);
  for (let index = 1; index < telemetryTrace.length; index++) {
    const current = nearestVertexIndex(telemetryTrace[index]!, line, count);
    let delta = current - previous;
    if (delta > count / 2) delta -= count;
    else if (delta < -count / 2) delta += count;
    total += delta;
    previous = current;
  }
  return total > 0 ? 1 : total < 0 ? -1 : 0;
}

/** Direction the car is seen circulating when the telemetry is drawn over this centerline. */
export function drawnDirection(line: readonly PlanPoint[], telemetryTrace: readonly PlanPoint[]): DrawnDirection | null {
  const order = drawnDirectionFromPointOrder(line);
  const travel = traversalSign(line, telemetryTrace);
  if (!order || travel === 0) return null;
  if (travel > 0) return order;
  return order === "CW" ? "CCW" : "CW";
}

function distanceToSegmentSquared(point: PlanPoint, a: PlanPoint, b: PlanPoint): number {
  const abx = b.x - a.x;
  const abz = b.z - a.z;
  const lengthSquared = abx * abx + abz * abz;
  let t = lengthSquared === 0 ? 0 : ((point.x - a.x) * abx + (point.z - a.z) * abz) / lengthSquared;
  t = Math.max(0, Math.min(1, t));
  const dx = point.x - (a.x + abx * t);
  const dz = point.z - (a.z + abz * t);
  return dx * dx + dz * dz;
}

/**
 * Mean distance from each point to the closed polyline. Keeps the closest `keepFraction` of the
 * points so pit-lane and off-track excursions do not decide the verdict.
 */
function meanNearestDistance(points: readonly PlanPoint[], line: readonly PlanPoint[], keepFraction = 0.9): number {
  const count = closedSegmentCount(line);
  if (points.length === 0 || count < 2) return Number.POSITIVE_INFINITY;
  const distances = points.map((point) => {
    let best = Infinity;
    for (let index = 0; index < count; index++) {
      best = Math.min(best, distanceToSegmentSquared(point, line[index]!, line[(index + 1) % count]!));
    }
    return Math.sqrt(best);
  });
  distances.sort((a, b) => a - b);
  const kept = distances.slice(0, Math.max(1, Math.ceil(distances.length * keepFraction)));
  return kept.reduce((sum, value) => sum + value, 0) / kept.length;
}

export interface OverlayFit {
  asIs: number;
  mirroredX: number;
  mirroredZ: number;
}

/** Mean nearest distance of the telemetry to the line as-is, with X negated, and with Z negated. */
export function overlayFit(telemetry: readonly PlanPoint[], line: readonly PlanPoint[]): OverlayFit {
  return {
    asIs: meanNearestDistance(telemetry, line),
    mirroredX: meanNearestDistance(telemetry.map(({ x, z }) => ({ x: -x, z })), line),
    mirroredZ: meanNearestDistance(telemetry.map(({ x, z }) => ({ x, z: -z })), line),
  };
}

function cumulativeLengths(line: readonly PlanPoint[], count: number): { cumulative: number[]; total: number } {
  const cumulative = [0];
  for (let index = 1; index <= count; index++) {
    const a = line[index - 1]!;
    const b = line[index % count]!;
    cumulative.push(cumulative[index - 1]! + Math.hypot(b.x - a.x, b.z - a.z));
  }
  return { cumulative, total: cumulative[count]! };
}

const MIN_TURN_RADIANS = 0.05;

/**
 * Side a corner turns while travelling along increasing line indices, from the signed turning
 * angle over the arc [startFrac, endFrac] of the closed line. With Z down on screen a positive
 * (clockwise) turn is a right-hander. Null when the arc is essentially straight.
 */
function cornerTurnSign(line: readonly PlanPoint[], startFrac: number, endFrac: number): TurnSide | null {
  const count = closedSegmentCount(line);
  if (count < 4) return null;
  const { cumulative, total } = cumulativeLengths(line, count);
  if (!(total > 0)) return null;
  const start = startFrac * total;
  const end = endFrac >= startFrac ? endFrac * total : (endFrac + 1) * total;
  const arc: PlanPoint[] = [];
  for (let lap = 0; lap < 2; lap++) {
    for (let index = 0; index < count; index++) {
      const distance = cumulative[index]! + lap * total;
      if (distance >= start && distance <= end) arc.push(line[index]!);
    }
  }
  if (arc.length < 3) return null;
  let turn = 0;
  for (let index = 1; index < arc.length - 1; index++) {
    const ax = arc[index]!.x - arc[index - 1]!.x;
    const az = arc[index]!.z - arc[index - 1]!.z;
    const bx = arc[index + 1]!.x - arc[index]!.x;
    const bz = arc[index + 1]!.z - arc[index]!.z;
    turn += Math.atan2(ax * bz - az * bx, ax * bx + az * bz);
  }
  if (Math.abs(turn) < MIN_TURN_RADIANS) return null;
  return turn > 0 ? "right" : "left";
}

interface LabelledCorner {
  number: number;
  startFrac: number;
  endFrac: number;
  side: TurnSide;
}

interface GuideSegment {
  key: string;
  startFrac: number;
  endFrac: number;
}

interface GuideCorner {
  number: number;
  direction?: string;
}

function readJson<T>(path: string): T | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : null;
}

/** First candidate slug that has both a per-game segments file and a meta guide. */
export function findGuideSlug(gameId: string, candidates: readonly string[]): string | null {
  for (const slug of candidates) {
    if (
      existsSync(resolve(PACKAGES_DIR, `game-${gameId}-metadata/assets/catalog/tracks`, `${slug}-segments.json`))
      && existsSync(resolve(PACKAGES_DIR, "shared/data/tracks/meta", `${slug}.json`))
    ) return slug;
  }
  return null;
}

/** Corners whose guide text states left or right. Straights, chicane groups without a direction, and unnumbered segments are dropped. */
export function labelledCorners(gameId: string, slug: string): LabelledCorner[] {
  const segments = readJson<{ segments?: GuideSegment[] }>(resolve(PACKAGES_DIR, `game-${gameId}-metadata/assets/catalog/tracks`, `${slug}-segments.json`))?.segments ?? [];
  const meta = readJson<{ corners?: GuideCorner[] }>(resolve(PACKAGES_DIR, "shared/data/tracks/meta", `${slug}.json`));
  const sides = new Map<number, TurnSide>();
  for (const corner of meta?.corners ?? []) {
    if (corner.direction === "left" || corner.direction === "right") sides.set(corner.number, corner.direction);
  }
  const corners: LabelledCorner[] = [];
  for (const segment of segments) {
    const match = /^t(\d+)$/i.exec(segment.key);
    const side = match ? sides.get(Number(match[1])) : undefined;
    if (match && side) corners.push({ number: Number(match[1]), startFrac: segment.startFrac, endFrac: segment.endFrac, side });
  }
  return corners;
}

interface CornerAgreement {
  agree: number;
  total: number;
  ratio: number;
}

/** Fraction of measurable labelled corners whose drawn turn side equals the guide's side. */
export function cornerAgreement(line: readonly PlanPoint[], corners: readonly LabelledCorner[]): CornerAgreement {
  let agree = 0;
  let total = 0;
  for (const corner of corners) {
    const drawn = cornerTurnSign(line, corner.startFrac, corner.endFrac);
    if (!drawn) continue;
    total++;
    if (drawn === corner.side) agree++;
  }
  return { agree, total, ratio: total === 0 ? Number.NaN : agree / total };
}
