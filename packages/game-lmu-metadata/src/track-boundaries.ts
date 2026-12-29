import { readFileSync } from "node:fs";
import { createPackCache, gamePackFile } from "@raceiq/shared/platform/runtime/asset-packs";
import { lmuTrackCatalog, resolveLMUTrack } from "./catalog";
import type { Point, TrackBoundary } from "@raceiq/shared/racing/tracks/geometry/types";
import { applyAlignment, computeAlignment } from "@raceiq/shared/racing/tracks/geometry/points";
import { loadTrackGeometryCenterline } from "@raceiq/shared/racing/tracks/storage/meta";

type LMUTrackBoundaries = TrackBoundary & { raceLine: Point[] | null };

const boundaryCache = createPackCache<string, LMUTrackBoundaries>("lmu");
const tracksById = new Map(lmuTrackCatalog.map((track) => [track.id, track]));
const outlineCache = createPackCache<string, Point[]>("lmu");

type PathPoint = Point & { y?: number };

interface PathAttributes {
  matches: boolean;
  data?: string;
  heights?: number[];
}

const attributeReaders = {
  id: (path: PathAttributes, value: string, id: string) => { path.matches ||= value.toLowerCase() === id; },
  class: (path: PathAttributes, value: string, id: string) => { path.matches ||= value.toLowerCase().split(/\s+/).includes(id); },
  d: (path: PathAttributes, value: string) => { path.data = value; },
  "data-heights": (path: PathAttributes, value: string) => { path.heights = value.trim().split(/\s+/).map(Number); },
};
const drawCommands = new Set(["M", "L"]);

function readAttributes(source: string, id: string): PathAttributes {
  const path: PathAttributes = { matches: false };
  // Match attributes independently: overlapping wildcards backtrack on long paths.
  for (const attribute of source.matchAll(/\s(id|class|d|data-heights)\s*=\s*(["'])(.*?)\2/gi)) {
    attributeReaders[attribute[1].toLowerCase() as keyof typeof attributeReaders](path, attribute[3], id);
  }
  return path;
}

function findPath(svg: string, id: string): { data: string; heights?: number[] } | null {
  for (const path of svg.matchAll(/<path\b([^>]*)>/gi)) {
    const { matches, data, heights } = readAttributes(path[1], id);
    if (matches && data) return { data, heights };
  }
  return null;
}

function isCommand(token: string): boolean {
  return /^[MLZ]$/i.test(token);
}

function readPoint(tokens: readonly string[], index: number): PathPoint | null {
  if (index + 1 >= tokens.length || isCommand(tokens[index]) || isCommand(tokens[index + 1])) return null;
  return { x: Number(tokens[index]), z: Number(tokens[index + 1]) };
}

function readPoints(data: string): PathPoint[] {
  const tokens: readonly string[] = data.match(/[MLZ]|[-+]?(?:\d*\.)?\d+/gi) ?? [];
  const points: PathPoint[] = [];
  let command = "";
  for (let index = 0; index < tokens.length; index += 2) {
    if (isCommand(tokens[index])) command = tokens[index++].toUpperCase();
    const point = drawCommands.has(command) ? readPoint(tokens, index) : null;
    if (!point) break;
    points.push(point);
  }
  return points;
}

function applyHeights(points: PathPoint[], heights: readonly number[] | undefined): void {
  if (heights?.length !== points.length || !heights.every(Number.isFinite)) return;
  for (let i = 0; i < points.length; i++) points[i].y = heights[i];
}

function parsePath(svg: string, id: string): PathPoint[] | null {
  const path = findPath(svg, id);
  if (!path) return null;
  const points = readPoints(path.data);
  applyHeights(points, path.heights);
  return points.length > 10 ? points : null;
}

function loadBoundaries(trackId: string): LMUTrackBoundaries | null {
  const track = tracksById.get(trackId) ?? resolveLMUTrack(trackId);
  const file = track ? gamePackFile("lmu", track.boundariesSvg) : null;
  if (!file) return null;
  try {
    const svg = readFileSync(file, "utf8");
    const leftEdge = parsePath(svg, "left");
    const rightEdge = parsePath(svg, "right");
    const centerLine = parsePath(svg, "center-line");
    if (!leftEdge || !rightEdge || !centerLine) return null;
    return { leftEdge, rightEdge: rightEdge.reverse(), centerLine, pitLane: parsePath(svg, "pit-lane"), raceLine: parsePath(svg, "racing-line") };
  } catch {
    return null;
  }
}

/** Load LMU's shipped track limits in native game-world meters, without trajectory fitting. */
export function getLMUTrackBoundaries(trackId: string): LMUTrackBoundaries | null {
  return boundaryCache.resolve(trackId, () => loadBoundaries(trackId));
}

/**
 * Variant exports can begin anywhere on the lap; LMU's timing line follows the
 * venue's main layout. A variant that misses the main layout's line (Silverstone
 * National) uses the line of a sibling layout on its own pit straight.
 */
const VENUE_START_TOLERANCE_M = 50;

function venueStarts(trackId: string): Point[] {
  const assetId = (tracksById.get(trackId) ?? resolveLMUTrack(trackId))?.boundariesSvg.split("/").pop()?.replace(/\.track\.svg$/, "");
  const venueAssetId = assetId?.split("-")[0];
  if (!venueAssetId || venueAssetId === assetId) return [];
  const mainAsset = `tracks/${venueAssetId}.track.svg`;
  const siblings = lmuTrackCatalog.filter((track) => track.boundariesSvg.startsWith(`tracks/${venueAssetId}-`) && track.boundariesSvg !== `tracks/${assetId}.track.svg`);
  return [...lmuTrackCatalog.filter((track) => track.boundariesSvg === mainAsset), ...siblings].flatMap((track) => getLMUTrackBoundaries(track.id)?.centerLine?.[0] ?? []);
}

function startAt(native: Point[], start: Point, ahead: Point | null, toleranceM = Infinity): Point[] | null {
  const last = native[native.length - 1];
  const count = last.x === native[0].x && last.z === native[0].z ? native.length - 1 : native.length;
  let index = 0;
  let distance = Infinity;
  for (let i = 0; i < count; i++) {
    const squared = (native[i].x - start.x) ** 2 + (native[i].z - start.z) ** 2;
    if (squared < distance) { distance = squared; index = i; }
  }
  if (Math.sqrt(distance) > toleranceM) return null;
  const next = native[(index + 1) % count];
  const previous = native[(index + count - 1) % count];
  const direction = !ahead || (next.x - previous.x) * (ahead.x - start.x) + (next.z - previous.z) * (ahead.z - start.z) >= 0 ? 1 : -1;
  const outline = new Array<Point>(count + 1);
  for (let i = 0; i < count; i++) outline[i] = native[(index + direction * i + count) % count];
  outline[count] = outline[0];
  return outline;
}

/**
 * Layouts borrowing another game's geometry keep the native SVG shape but adopt
 * that geometry's lap origin and direction so its segment fractions land on the
 * right corners. Layouts measured in LMU keep their native driving direction and
 * start at the venue's timing line when they run through it.
 * Track-limit edge pairing remains untouched.
 */
export function getLMUTrackOutline(trackId: string): Point[] | null {
  return outlineCache.resolve(trackId, () => loadOutline(trackId));
}

function loadOutline(trackId: string): Point[] | null {
  const track = tracksById.get(trackId) ?? resolveLMUTrack(trackId);
  const native = getLMUTrackBoundaries(track?.id ?? trackId)?.centerLine;
  if (!native) return null;
  const aligned = track?.commonTrackName ? alignToCommonGeometry(native, track.commonTrackName) : null;
  return aligned ?? startAtVenueLine(native, trackId);
}

function alignToCommonGeometry(native: Point[], slug: string): Point[] | null {
  const reference = loadTrackGeometryCenterline(slug, "lmu");
  const alignment = reference && computeAlignment(reference, native);
  return alignment ? startAt(native, applyAlignment(reference[0], alignment), applyAlignment(reference[1], alignment)) : null;
}

function startAtVenueLine(native: Point[], trackId: string): Point[] {
  for (const start of venueStarts(trackId)) {
    const outline = startAt(native, start, null, VENUE_START_TOLERANCE_M);
    if (outline) return outline;
  }
  return native;
}
