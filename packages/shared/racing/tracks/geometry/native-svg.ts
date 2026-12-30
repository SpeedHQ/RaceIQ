import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gameFileRoots, gameTrackSvgFile } from "../../../platform/runtime/asset-packs";
import { readDataFile } from "../storage/files";
import type { Point, TrackBoundary } from "./types";

type SvgPoint = { x: number; y: number };

function findPathData(svg: string, className: string, routeId: string | null = null): string | undefined {
  const paths = [...svg.matchAll(/<path\b([^>]*?)\bd="([^"]*)"([^>]*)>/gs)];
  return paths.find(([_, before, , after]) => {
    const attributes = `${before} ${after}`;
    return attributes.match(/\bclass="([^"]*)"/)?.[1].split(/\s+/).includes(className) && (routeId === null || attributes.match(/\bdata-route="([^"]*)"/)?.[1] === routeId);
  })?.[2];
}

function sampleCubic(p0: SvgPoint, p1: SvgPoint, p2: SvgPoint, p3: SvgPoint): SvgPoint[] {
  const controlLength = Math.hypot(p1.x - p0.x, p1.y - p0.y) + Math.hypot(p2.x - p1.x, p2.y - p1.y) + Math.hypot(p3.x - p2.x, p3.y - p2.y);
  const count = Math.max(1, Math.ceil(controlLength / 0.25));
  const samples: SvgPoint[] = [];
  for (let j = 1; j <= count; j++) {
    const t = j / count,
      u = 1 - t;
    samples.push({ x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x, y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y });
  }
  return samples;
}

type PathState = { points: SvgPoint[]; current: SvgPoint; start: SvgPoint | null; command: string };

function applyPathCommand(state: PathState, readPoint: () => SvgPoint): boolean {
  const { command } = state;
  if (command === "M" || command === "L") {
    state.current = readPoint();
    if (command === "M") {
      state.start = state.current;
      state.command = "L";
    }
    state.points.push(state.current);
    return true;
  }
  if (command === "C") {
    const p0 = state.current,
      p1 = readPoint(),
      p2 = readPoint(),
      p3 = readPoint();
    state.points.push(...sampleCubic(p0, p1, p2, p3));
    state.current = p3;
    return true;
  }
  if (command === "Z" || command === "z") {
    const { start, current } = state;
    if (start && (current.x !== start.x || current.y !== start.y)) state.points.push(start);
    state.current = start ?? current;
    state.command = "";
    return true;
  }
  return false;
}

export function parseSvgPath(svg: string, className: string, routeId: string | null = null): SvgPoint[] | null {
  const tokens = findPathData(svg, className, routeId)?.match(/[A-Za-z]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return null;
  const state: PathState = { points: [], current: { x: 0, y: 0 }, start: null, command: "" };
  let i = 0;
  const number = () => Number(tokens[i++]);
  const readPoint = (): SvgPoint => ({ x: number(), y: number() });
  while (i < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[i])) state.command = tokens[i++];
    if (!applyPathCommand(state, readPoint)) return null;
  }
  return state.points.length >= 2 ? state.points : null;
}

export function svgPathLength(points: SvgPoint[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  return total;
}
export function resampleSvgPath(points: SvgPoint[], count: number): SvgPoint[] {
  const cumulative = [0];
  for (let i = 1; i < points.length; i++) cumulative.push(cumulative[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  const total = cumulative[cumulative.length - 1],
    result: SvgPoint[] = [];
  let seg = 1;
  for (let k = 0; k < count; k++) {
    const target = (total * k) / count;
    while (seg < cumulative.length - 1 && cumulative[seg] < target) seg++;
    const span = cumulative[seg] - cumulative[seg - 1],
      t = span ? (target - cumulative[seg - 1]) / span : 0,
      a = points[seg - 1],
      b = points[seg];
    result.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  return result;
}
function nearest(points: SvgPoint[], p: SvgPoint): number {
  let best = 0,
    dist = Infinity;
  points.forEach((q, i) => {
    const d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
    if (d < dist) {
      best = i;
      dist = d;
    }
  });
  return best;
}
export function alignSvgPath(points: SvgPoint[], racing: SvgPoint[]): SvgPoint[] {
  const start = nearest(points, racing[0]),
    forward = points[(start + Math.min(20, points.length - 1)) % points.length],
    backward = points[(start - Math.min(20, points.length - 1) + points.length) % points.length];
  const target = racing[Math.min(20, racing.length - 1)];
  if ((forward.x - target.x) ** 2 + (forward.y - target.y) ** 2 > (backward.x - target.x) ** 2 + (backward.y - target.y) ** 2) points = [...points].reverse();
  const index = nearest(points, racing[0]);
  return points.slice(index).concat(points.slice(0, index));
}


interface NativeSvgTrack {
  boundary: TrackBoundary;
  raceLine: Point[] | null;
  altitude: number[] | null;
}

/** Keyed by file, so an updated pack is read again. */
const nativeCache = new Map<string, NativeSvgTrack | null>();

function toPoints(points: SvgPoint[]): Point[] {
  return points.map((p) => ({ x: p.x, z: p.y }));
}

function parseNumberList(value: string | undefined, allowGaps = false): number[] | null {
  if (!value) return null;
  const tokens = value.trim().split(/\s+/);
  const numbers = tokens.map(Number);
  return numbers.every((n, i) => Number.isFinite(n) || (allowGaps && tokens[i] === "NaN")) ? numbers : null;
}

function pathHeights(svg: string, className: string): number[] | null {
  const tag = [...svg.matchAll(/<path\b[^>]*>/g)].find(([attributes]) =>
    attributes.match(/\bclass="([^"]*)"/)?.[1].split(/\s+/).includes(className),
  )?.[0];
  return parseNumberList(tag?.match(/\bdata-heights="([^"]*)"/)?.[1], true);
}

function withHeights(points: SvgPoint[], heights: number[] | null): (Point & { y?: number })[] {
  return heights?.length === points.length
    ? points.map((p, i) => Number.isFinite(heights[i]) ? { x: p.x, y: heights[i], z: p.y } : { x: p.x, z: p.y })
    : toPoints(points);
}

function loadNativeSvgTrack(gameId: string, slug: string): NativeSvgTrack | null {
  if (!/^[a-z0-9-]+$/.test(slug)) return null;
  const file = gameTrackSvgFile(gameId, slug);
  if (!file) return null;
  const cached = nativeCache.get(file);
  if (cached !== undefined) return cached;
  const svg = readDataFile(file);
  const left = svg ? parseSvgPath(svg, "left") : null;
  const right = svg ? parseSvgPath(svg, "right") : null;
  if (!svg || !left || !right) {
    nativeCache.set(file, null);
    return null;
  }
  const center = parseSvgPath(svg, "center-line");
  const pit = parseSvgPath(svg, "pit-lane");
  const race = parseSvgPath(svg, "racing-line");
  const leftEdge = withHeights(left, pathHeights(svg, "left"));
  const rightEdge = withHeights(right, pathHeights(svg, "right"));
  const centerHeights = center ? pathHeights(svg, "center-line") : null;
  const result: NativeSvgTrack = {
    boundary: {
      leftEdge,
      rightEdge,
      centerLine: center ? withHeights(center, centerHeights) : leftEdge.map((p, i) => ({ x: (p.x + (rightEdge[i] ?? p).x) / 2, z: (p.z + (rightEdge[i] ?? p).z) / 2 })),
      pitLane: pit ? toPoints(pit) : null,
    },
    raceLine: race ? toPoints(race) : null,
    altitude: center && centerHeights?.length === center.length && centerHeights.every(Number.isFinite) ? centerHeights : null,
  };
  nativeCache.set(file, result);
  return result;
}

/** Forza names its track files `<slug>-<ordinal>`; this finds that name for a layout. */
export function numberedTrackSlug(gameId: string, slug: string): string | null {
  if (!/^[a-z0-9-]+$/.test(slug)) return null;
  const name = new RegExp(`^(${slug}-\\d+)\\.track\\.svg$`);
  for (const directory of gameFileRoots(gameId).map((root) => join(root, "tracks")).filter((path) => existsSync(path))) {
    for (const file of readdirSync(directory)) {
      const match = name.exec(file);
      if (match) return match[1]!;
    }
  }
  return null;
}

/** Native game-asset `<slug>.track.svg` track limits in game world coordinates (x = X, z = Z), unresampled. */
export function loadNativeSvgBoundary(gameId: string, slug: string): TrackBoundary | null {
  return loadNativeSvgTrack(gameId, slug)?.boundary ?? null;
}

/** Optional `center-line` `data-heights`: per-vertex game Y along the centerline. */
export function loadNativeSvgAltitude(gameId: string, slug: string): number[] | null {
  return loadNativeSvgTrack(gameId, slug)?.altitude ?? null;
}

/** Optional `racing-line` path from the native SVG; null when the asset carries none. */
export function loadNativeSvgRaceLine(gameId: string, slug: string): Point[] | null {
  return loadNativeSvgTrack(gameId, slug)?.raceLine ?? null;
}

const generatedLineCache = new Map<string, Point[] | null>();

/** Optional `raceiq-racing-line` path in any track or free-roam map SVG; `routeId` selects a path by `data-route`. */
export function loadGeneratedRaceLine(file: string, routeId: string | null = null): Point[] | null {
  const key = `${file}#${routeId ?? ""}`;
  const cached = generatedLineCache.get(key);
  if (cached !== undefined) return cached;
  const svg = readDataFile(file);
  const path = svg ? parseSvgPath(svg, "raceiq-racing-line", routeId) : null;
  const line = path ? toPoints(path) : null;
  generatedLineCache.set(key, line);
  return line;
}
