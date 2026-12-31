import type { AlignedLapTrace } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { GeneratedLine, RacingLinePhase } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { GameId } from "@raceiq/shared/games/ids";
import { CONTACT_DROP_M } from "@raceiq/scene-3d/wireframe/TireTrails";
import type { Pt } from "../../track-map-geometry";

export interface PathPoint extends Pt {
  y: number;
}

/** Points around one lap. `distance` rises and is measured along the suggested line, so equal distances sit side by side. */
export interface ScenePath {
  points: PathPoint[];
  distance: number[];
  /** Length of the whole lap; distances wrap at it. */
  length: number;
}

interface TargetPath extends ScenePath {
  speedMps: number[];
  phase: RacingLinePhase[];
}

interface DrivenPath extends ScenePath {
  speedMps: number[];
  throttle: number[];
  brake: number[];
}

export interface RoadEdges {
  left: PathPoint[];
  right: PathPoint[];
  closed: boolean;
}

export interface CoachTrack {
  target: TargetPath;
  driven: DrivenPath | null;
  edges: RoadEdges | null;
  /** The recording has heights, so installed scenery lines up with the lap. */
  hasHeight: boolean;
}

interface PathSample extends PathPoint {
  /** Direction of travel, unit length in x/z. */
  dirX: number;
  dirZ: number;
  slope: number;
  index: number;
  fraction: number;
}

const SEARCH_WINDOW = 40;
const SEARCH_REACH_M = 30;
const CLOSED_ROAD_GAP_M = 60;

/** Finds the nearest point, looking near the last answer first so roads that cross or run side by side do not swap. */
export function nearestFinder(points: readonly Pt[]): (x: number, z: number) => number {
  const count = points.length;
  let last = -1;
  const scan = (x: number, z: number, from: number, steps: number) => {
    let index = 0, best = Infinity, step = 0;
    for (let i = 0; i < steps; i++) {
      const at = (((from + i) % count) + count) % count;
      const distance = (points[at]!.x - x) ** 2 + (points[at]!.z - z) ** 2;
      if (distance < best) { best = distance; index = at; step = i; }
    }
    return { index, best, inside: step > 0 && step < steps - 1 };
  };
  return (x, z) => {
    if (last >= 0 && count > SEARCH_WINDOW * 2) {
      const near = scan(x, z, last - SEARCH_WINDOW, SEARCH_WINDOW * 2 + 1);
      if (near.inside && near.best <= SEARCH_REACH_M ** 2) return (last = near.index);
    }
    return (last = scan(x, z, 0, count).index);
  };
}

/** Recorded heights with gaps filled from the last known one, or null when the game records none. */
function fillHeights(heights: ArrayLike<number>): number[] | null {
  let known = Array.from(heights).find(Number.isFinite);
  if (known === undefined) return null;
  return Array.from(heights, (height) => (known = Number.isFinite(height) ? height : known!));
}

function indexAt(distance: readonly number[], at: number): number {
  let low = 0, high = distance.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (distance[middle]! <= at) low = middle;
    else high = middle;
  }
  return low;
}

/** `at` moved by whole laps into the path's own range; a distance in the gap between two laps goes to the nearer end. */
function wrapIntoPath({ distance, length }: ScenePath, at: number): number {
  const first = distance[0]!, last = distance[distance.length - 1]!;
  const wrapped = first + ((((at - first) % length) + length) % length);
  if (wrapped <= last) return wrapped;
  return wrapped - last <= first + length - wrapped ? last : first;
}

export function samplePath(path: ScenePath, at: number): PathSample {
  const wrapped = wrapIntoPath(path, at);
  const index = indexAt(path.distance, wrapped);
  const next = Math.min(index + 1, path.points.length - 1);
  const a = path.points[index]!, b = path.points[next]!;
  const span = path.distance[next]! - path.distance[index]!;
  const fraction = span > 0 ? Math.min(1, Math.max(0, (wrapped - path.distance[index]!) / span)) : 0;
  let behind = index, ahead = next;
  while (behind > 0 && path.distance[index]! - path.distance[behind]! < 3) behind--;
  while (ahead < path.points.length - 1 && path.distance[ahead]! - path.distance[next]! < 3) ahead++;
  const from = path.points[behind]!, to = path.points[ahead]!;
  const run = Math.hypot(to.x - from.x, to.z - from.z) || 1;
  return {
    x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction, z: a.z + (b.z - a.z) * fraction,
    dirX: (to.x - from.x) / run, dirZ: (to.z - from.z) / run, slope: (to.y - from.y) / run, index, fraction,
  };
}

export function valueAt(values: readonly number[], { index, fraction }: PathSample): number {
  const value = values[index]!;
  return value + ((values[index + 1] ?? value) - value) * fraction;
}

/** Measures driven points along the suggested line. The result never runs backwards and may start just below zero. */
export function distancesAlong(points: readonly Pt[], line: ScenePath): number[] {
  const nearest = nearestFinder(line.points);
  let previous: number | undefined;
  return points.map(({ x, z }) => {
    const index = nearest(x, z);
    const before = line.points[Math.max(0, index - 1)]!, after = line.points[Math.min(line.points.length - 1, index + 1)]!;
    const spacing = Math.hypot(after.x - before.x, after.z - before.z) || 1;
    const along = ((x - line.points[index]!.x) * (after.x - before.x) + (z - line.points[index]!.z) * (after.z - before.z)) / spacing;
    let distance = line.distance[index]! + Math.max(-spacing, Math.min(spacing, along));
    if (previous === undefined) distance -= distance > line.length / 2 ? line.length : 0;
    else distance = Math.max(previous, distance + Math.round((previous - distance) / line.length) * line.length);
    return (previous = distance);
  });
}

type HeightAt = (point: Pt) => number;

/** The height beside `points`, read between the two nearest ones so a slope has no steps. */
function heightBeside(points: readonly PathPoint[]): HeightAt {
  const nearest = nearestFinder(points);
  return ({ x, z }) => {
    const index = nearest(x, z);
    const at = points[index]!;
    let height = at.y, best = Infinity;
    for (const next of [points[index - 1], points[index + 1]]) {
      if (!next) continue;
      const runX = next.x - at.x, runZ = next.z - at.z;
      const share = Math.min(1, Math.max(0, ((x - at.x) * runX + (z - at.z) * runZ) / (runX * runX + runZ * runZ || 1)));
      const away = Math.hypot(at.x + runX * share - x, at.z + runZ * share - z);
      if (away < best) { best = away; height = at.y + (next.y - at.y) * share; }
    }
    return height;
  };
}

function targetPath(line: GeneratedLine, heightAt: HeightAt): TargetPath {
  const points = line.points.map(([x, z]) => ({ x, y: heightAt({ x, z }), z }));
  const path = { points, distance: [...line.distance], length: line.length, speedMps: [...line.speed], phase: [...line.phase] };
  if (points.length > 1 && line.distance.at(-1)! < line.length) {
    path.points.push(points[0]!);
    path.distance.push(line.length);
    path.speedMps.push(line.speed[0]!);
    path.phase.push(line.phase[0]!);
  }
  return path;
}

/** Left and right points with the same index are not exactly opposite each other, so on a slope each side needs its own heights. */
function roadEdges({ left, right }: { left: Pt[]; right: Pt[] }, leftHeightAt: HeightAt, rightHeightAt: HeightAt): RoadEdges | null {
  const count = Math.min(left.length, right.length);
  if (count < 2) return null;
  const edges: RoadEdges = { left: [], right: [], closed: Math.hypot(left[0]!.x - left[count - 1]!.x, left[0]!.z - left[count - 1]!.z) < CLOSED_ROAD_GAP_M };
  for (let i = 0; i < count; i++) {
    const a = left[i]!, b = right[i]!;
    edges.left.push({ x: a.x, y: leftHeightAt(a), z: a.z });
    edges.right.push({ x: b.x, y: rightHeightAt(b), z: b.z });
  }
  if (edges.closed) {
    edges.left.push(edges.left[0]!);
    edges.right.push(edges.right[0]!);
  }
  return edges;
}

/** AC EVO and LMU record the chassis; their roads lie below it. */
const heightAboveRoad = (gameId: GameId) => (gameId === "ac-evo" || gameId === "lmu" ? CONTACT_DROP_M : 0);

/** The suggested line, the lap and the road in one world. The lap supplies every height; without one the road is flat. */
export function buildCoachTrack({ gameId, line, trace, boundaries }: {
  gameId: GameId;
  line: GeneratedLine;
  trace: AlignedLapTrace | undefined;
  boundaries: { left: Pt[]; right: Pt[] } | null;
}): CoachTrack {
  const kept = trace ? Array.from(trace.positionX.keys()).filter((i) => Number.isFinite(trace.positionX[i]) && Number.isFinite(trace.positionZ[i])) : [];
  const heights = trace && fillHeights(kept.map((i) => trace.positionY[i]!));
  const drop = heightAboveRoad(gameId);
  const drivenPoints = kept.map((i, at) => ({ x: trace!.positionX[i]!, y: heights ? heights[at]! - drop : 0, z: trace!.positionZ[i]! }));
  const heightFinder = (): HeightAt => (heights ? heightBeside(drivenPoints) : () => 0);
  const target = targetPath(line, heightFinder());
  const values = (channel: Float32Array) => kept.map((i) => channel[i]!);
  return {
    target,
    driven: trace && kept.length > 1
      ? { points: drivenPoints, distance: distancesAlong(drivenPoints, target), length: line.length, speedMps: values(trace.speedMps), throttle: values(trace.throttle), brake: values(trace.brake) }
      : null,
    edges: boundaries && roadEdges(boundaries, heightFinder(), heightFinder()),
    hasHeight: heights != null,
  };
}
