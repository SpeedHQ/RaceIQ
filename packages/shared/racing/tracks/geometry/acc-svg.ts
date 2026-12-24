import { resolve } from "node:path";
import { gameAssetsDir } from "../../../platform/runtime/data-paths";
import { readDataFile } from "../storage/files";
import { alignSvgPath, parseSvgPath, resampleSvgPath, svgPathLength } from "./native-svg";
import type { TrackBoundary } from "./types";

const accTrackDir = resolve(gameAssetsDir("acc"), "tracks");
const boundaryCache = new Map<string, TrackBoundary | null>();

export function loadAccSvgBoundaryByName(slug: string): TrackBoundary | null {
  if (!/^[a-z0-9-]+$/.test(slug)) return null;
  const cached = boundaryCache.get(slug);
  if (cached !== undefined) return cached;
  const svg = readDataFile(resolve(accTrackDir, `${slug}.track.svg`));
  if (!svg) {
    boundaryCache.set(slug, null);
    return null;
  }
  const leftRaw = parseSvgPath(svg, "left"),
    rightRaw = parseSvgPath(svg, "right"),
    racing = parseSvgPath(svg, "racing-line"),
    pitRaw = parseSvgPath(svg, "pit-lane");
  if (!leftRaw || !rightRaw || !racing) {
    boundaryCache.set(slug, null);
    return null;
  }
  const count = Math.max(3, Math.ceil(Math.max(svgPathLength(leftRaw), svgPathLength(rightRaw)) / 2));
  const left = alignSvgPath(resampleSvgPath(leftRaw, count), racing);
  const right = alignSvgPath(resampleSvgPath(rightRaw, count), racing);
  // Source SVG center-line pairs spline control points by index even where
  // opposite edge windings differ; it can cross the infield by hundreds of
  // metres. Derive a centre from the aligned SVG edges instead.
  const leftEdge = left.map((p) => ({ x: p.x, z: p.y }));
  const rightEdge = right.map((p) => ({ x: p.x, z: p.y }));
  const result: TrackBoundary = {
    leftEdge,
    rightEdge,
    centerLine: leftEdge.map((p, i) => ({
      x: (p.x + rightEdge[i].x) / 2,
      z: (p.z + rightEdge[i].z) / 2,
    })),
    pitLane: pitRaw?.map((p) => ({ x: p.x, z: p.y })) ?? null,
  };
  boundaryCache.set(slug, result);
  return result;
}
