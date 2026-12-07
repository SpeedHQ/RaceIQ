import { resolve } from "node:path";
import { gameAssetsDir } from "@raceiq/shared/platform/runtime/data-paths";
import { readDataFile } from "@raceiq/shared/racing/tracks/storage/files";
import type { Point, TrackBoundary } from "@raceiq/shared/racing/tracks/geometry/types";

/** AC Evo world position in metres: X/Z plan, Y up. */
export interface Point3 extends Point {
  y: number;
}

export interface AcEvoWorldBoundary extends TrackBoundary {
  leftEdge: Point3[];
  rightEdge: Point3[];
  centerLine: Point3[];
}

const cache = new Map<string, AcEvoWorldBoundary | null>();

/** One track SVG path: plan nodes from `d` (x = X, y = Z) paired in order with `data-heights` (Y). */
function svgLine(svg: string, className: string, slug: string): Point3[] {
  const match = new RegExp(`<path class="${className}" d="([^"]+)" data-heights="([^"]+)"`).exec(svg);
  if (!match) throw new Error(`AC Evo track SVG ${slug} lacks ${className} with heights`);
  const plan = [...match[1].matchAll(/[ML] (\S+) (\S+)/g)];
  const heights = match[2].split(" ").map(Number);
  if (plan.length !== heights.length) throw new Error(`AC Evo track SVG ${slug} ${className} has ${plan.length} nodes but ${heights.length} heights`);
  const result = plan.map(([, x], i) => ({ x: Number(x), y: heights[i], z: Number(plan[i][2]) }));
  return match[1].trimEnd().endsWith("Z") ? [...result, result[0]] : result;
}

function cumulative(line: readonly Point3[]): number[] {
  const result = [0];
  for (let i = 1; i < line.length; i++) result.push(result[i - 1] + Math.hypot(line[i].x - line[i - 1].x, line[i].z - line[i - 1].z));
  return result;
}

/** `count` points evenly spaced by plan-view arc length; heights interpolate along the authored edge. */
function sample(line: readonly Point3[], count: number): Point3[] {
  const arc = cumulative(line);
  const total = arc[arc.length - 1];
  const result: Point3[] = [];
  let segment = 1;
  for (let k = 0; k < count; k++) {
    const target = (total * k) / count;
    while (segment < arc.length - 1 && arc[segment] < target) segment++;
    const span = arc[segment] - arc[segment - 1];
    const t = span ? (target - arc[segment - 1]) / span : 0;
    const a = line[segment - 1], b = line[segment];
    result.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });
  }
  return result;
}

function nearest(line: readonly Point3[], p: Point3): number {
  let best = 0, distance = Infinity;
  line.forEach((q, i) => {
    const d = (q.x - p.x) ** 2 + (q.z - p.z) ** 2;
    if (d < distance) {
      best = i;
      distance = d;
    }
  });
  return best;
}

/** Start each edge beside the ideal line's first node and run it in driving direction. */
function align(line: Point3[], racing: readonly Point3[]): Point3[] {
  const start = nearest(line, racing[0]);
  const step = Math.min(20, line.length - 1);
  const forward = line[(start + step) % line.length], backward = line[(start - step + line.length) % line.length];
  const target = racing[Math.min(20, racing.length - 1)];
  if ((forward.x - target.x) ** 2 + (forward.z - target.z) ** 2 > (backward.x - target.x) ** 2 + (backward.z - target.z) ** 2) line = [...line].reverse();
  const index = nearest(line, racing[0]);
  return line.slice(index).concat(line.slice(0, index));
}

/**
 * AC Evo's own track limits with authored heights, extracted from the installed game in native
 * world coordinates. Never fit to recorded laps: these are the lines the 3D track scene draws.
 */
export function loadAcEvoWorldBoundaryByName(slug: string): AcEvoWorldBoundary | null {
  if (!/^[a-z0-9-]+$/.test(slug)) return null;
  const svg = readDataFile(resolve(gameAssetsDir("ac-evo"), "tracks", `${slug}.track.svg`));
  if (!svg) {
    cache.set(slug, null);
    return null;
  }
  const left = svgLine(svg, "track-limit left", slug), right = svgLine(svg, "track-limit right", slug), racing = svgLine(svg, "racing-line", slug);
  const count = Math.max(3, Math.ceil(Math.max(cumulative(left).at(-1)!, cumulative(right).at(-1)!) / 2));
  const leftEdge = align(sample(left, count), racing);
  const rightEdge = align(sample(right, count), racing);
  const result: AcEvoWorldBoundary = {
    leftEdge,
    rightEdge,
    centerLine: leftEdge.map((p, i) => ({ x: (p.x + rightEdge[i].x) / 2, y: (p.y + rightEdge[i].y) / 2, z: (p.z + rightEdge[i].z) / 2 })),
    pitLane: null,
  };
  cache.set(slug, result);
  return result;
}
