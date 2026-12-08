import { resolve } from "node:path";
import { gameAssetsDir } from "../../../platform/runtime/data-paths";
import { readDataFile } from "../storage/files";
import type { Point, TrackBoundary } from "./types";

/** AC Evo world position in metres: X/Z plan, Y up. */
export interface Point3 extends Point {
  y: number;
}

export interface AcEvoWorldBoundary extends TrackBoundary {
  leftEdge: Point3[];
  rightEdge: Point3[];
  centerLine: Point3[];
}

/** Directory of extracted AC Evo `<slug>.track.svg` files. */
export const AC_EVO_TRACK_DIR = resolve(gameAssetsDir("ac-evo"), "tracks");

interface AcEvoTrackLines {
  boundary: AcEvoWorldBoundary;
  centerLine: Point3[];
  raceLine: Point3[];
}

const cache = new Map<string, AcEvoTrackLines | null>();

/**
 * One track SVG path: plan nodes from `d` (x = X, y = Z) paired in order with `data-heights` (Y).
 * Returns the authored nodes; `closed` marks a path ending in Z.
 */
function svgLine(svg: string, className: string, slug: string): { closed: boolean; nodes: Point3[] } {
  const match = new RegExp(`<path class="${className}" d="([^"]+)" data-heights="([^"]+)"`).exec(svg);
  if (!match) throw new Error(`AC Evo track SVG ${slug} lacks ${className} with heights`);
  const plan = [...match[1].matchAll(/[ML] (\S+) (\S+)/g)];
  const heights = match[2].split(" ").map(Number);
  if (plan.length !== heights.length) throw new Error(`AC Evo track SVG ${slug} ${className} has ${plan.length} nodes but ${heights.length} heights`);
  return {
    closed: match[1].trimEnd().endsWith("Z"),
    nodes: plan.map(([, x, z], i) => ({ x: Number(x), y: heights[i], z: Number(z) })),
  };
}

/** Authored nodes as a polyline, repeating the first node at the end of a closed path. */
function polyline({ closed, nodes }: { closed: boolean; nodes: Point3[] }): Point3[] {
  return closed ? [...nodes, nodes[0]] : nodes;
}

function cumulative(line: readonly Point3[]): number[] {
  const result = [0];
  for (let i = 1; i < line.length; i++) result.push(result[i - 1] + Math.hypot(line[i].x - line[i - 1].x, line[i].z - line[i - 1].z));
  return result;
}

/** `count` points evenly spaced by plan-view arc length; heights interpolate along the authored line. */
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

/** Start a loop beside the ideal line's first node and run it in driving direction. */
function align(line: Point3[], racing: readonly Point3[]): Point3[] {
  const start = nearest(line, racing[0]);
  const step = Math.min(20, line.length - 1);
  const forward = line[(start + step) % line.length], backward = line[(start - step + line.length) % line.length];
  const target = racing[Math.min(20, racing.length - 1)];
  if ((forward.x - target.x) ** 2 + (forward.z - target.z) ** 2 > (backward.x - target.x) ** 2 + (backward.z - target.z) ** 2) line = [...line].reverse();
  const index = nearest(line, racing[0]);
  return line.slice(index).concat(line.slice(0, index));
}

/** Resample a closed authored loop at ~2 m spacing, starting at the lap origin. */
function loop(line: readonly Point3[], racing: readonly Point3[], count: number): Point3[] {
  return align(sample(line, count), racing);
}

function spacingCount(...lines: readonly Point3[][]): number {
  return Math.max(3, Math.ceil(Math.max(...lines.map((line) => cumulative(line).at(-1)!)) / 2));
}

function load(slug: string): AcEvoTrackLines | null {
  if (!/^[a-z0-9-]+$/.test(slug)) return null;
  const cached = cache.get(slug);
  if (cached !== undefined) return cached;
  const svg = readDataFile(resolve(AC_EVO_TRACK_DIR, `${slug}.track.svg`));
  if (!svg) {
    cache.set(slug, null);
    return null;
  }
  const left = polyline(svgLine(svg, "track-limit left", slug));
  const right = polyline(svgLine(svg, "track-limit right", slug));
  const center = polyline(svgLine(svg, "center-line", slug));
  // The ideal line's first node is the lap origin every other line is aligned to.
  const raceLine = svgLine(svg, "racing-line", slug).nodes;
  const edgeCount = spacingCount(left, right);
  const leftEdge = loop(left, raceLine, edgeCount);
  const rightEdge = loop(right, raceLine, edgeCount);
  const result: AcEvoTrackLines = {
    boundary: {
      leftEdge,
      rightEdge,
      centerLine: leftEdge.map((p, i) => ({ x: (p.x + rightEdge[i].x) / 2, y: (p.y + rightEdge[i].y) / 2, z: (p.z + rightEdge[i].z) / 2 })),
      pitLane: null,
    },
    centerLine: loop(center, raceLine, spacingCount(center)),
    raceLine,
  };
  cache.set(slug, result);
  return result;
}

/**
 * AC Evo's own track limits with authored heights, extracted from the installed game in native
 * world coordinates. Never fit to recorded laps: these are the lines the 3D track scene draws.
 */
export function loadAcEvoSvgBoundaryByName(slug: string): AcEvoWorldBoundary | null {
  return load(slug)?.boundary ?? null;
}

/** The game's authored track centre spline (~2 m spacing), starting at the lap origin in driving direction. */
export function loadAcEvoCenterLineByName(slug: string): Point3[] | null {
  return load(slug)?.centerLine ?? null;
}

/** The game's authored ideal (racing) line nodes; node 0 is the lap origin. */
export function loadAcEvoRaceLineByName(slug: string): Point3[] | null {
  return load(slug)?.raceLine ?? null;
}
