/**
 * Write road heights into the bundled LMU track maps from an installed Le Mans Ultimate.
 * Run after the maps are regenerated: bun packages/lap-replay/dev/lmu-track-heights.ts [game folder]
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { lmuTrackCatalog } from "@raceiq/game-lmu-metadata/catalog";
import { replaceGameFile } from "@raceiq/test-support/data/replace-game-file";
import { parseCollisionMesh } from "../server/lmu-scene/cbash";
import { lmuGameRoots, lmuLocationsDirectory } from "../server/lmu-scene/install";
import { findLmuLayout, lmuLayoutIndex } from "../server/lmu-scene/layouts";
import { readMasMember } from "../server/lmu-scene/mas";
import { surfaceClassList } from "../server/lmu-scene/surfaces";
import { buildLmuVenue, type LmuVenue, type LmuVenueMesh } from "../server/lmu-scene/venue";

const locations = [...lmuGameRoots(process.argv[2])].map(lmuLocationsDirectory).find(path => path !== undefined);
if (!locations) throw new Error("Le Mans Ultimate is not installed");
const assets = resolve(import.meta.dir, "../../game-lmu/assets");
const index = lmuLayoutIndex(locations);

const BIN = 8;
const MAX_MISSING_SHARE = 0.05;
/** Steepest climb between neighbouring points, including a kerb edge; anything steeper is another surface. */
const MAX_GRADE = 0.3;
const MAX_LEDGE = 0.4;
type Triangle = [ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number];
type Ground = (x: number, z: number) => number[];

function binTriangle(bins: Map<string, Triangle[]>, triangle: Triangle): void {
  const [ax, , az, bx, , bz, cx, , cz] = triangle;
  for (let x = Math.floor(Math.min(ax, bx, cx) / BIN); x <= Math.floor(Math.max(ax, bx, cx) / BIN); x++)
    for (let z = Math.floor(Math.min(az, bz, cz) / BIN); z <= Math.floor(Math.max(az, bz, cz) / BIN); z++) {
      const bin = bins.get(`${x},${z}`);
      if (bin) bin.push(triangle);
      else bins.set(`${x},${z}`, [triangle]);
    }
}

function binGroup(bins: Map<string, Triangle[]>, { positions, indices }: LmuVenueMesh, { material, start, count }: LmuVenueMesh["groups"][number]): void {
  if (surfaceClassList[material]!.maxHeight !== undefined) return;
  for (let i = start; i < start + count; i += 3) {
    binTriangle(bins, [0, 1, 2].flatMap(k => [...positions.subarray(indices[i + k]! * 3, indices[i + k]! * 3 + 3)]) as Triangle);
  }
}

function isInside(u: number, v: number): boolean {
  return u >= -1e-4 && v >= -1e-4 && u + v <= 1.0001;
}

function triangleHeight([ax, ay, az, bx, by, bz, cx, cy, cz]: Triangle, x: number, z: number): number | undefined {
  const area = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
  if (Math.abs(area) < 1e-9) return;
  const u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / area;
  const v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / area;
  return isInside(u, v) ? u * ay + v * by + (1 - u - v) * cy : undefined;
}

/** Every ground height at a point, from surfaces a car can drive over. */
function groundLookup({ meshes }: LmuVenue): Ground {
  const bins = new Map<string, Triangle[]>();
  for (const mesh of meshes) for (const group of mesh.groups) binGroup(bins, mesh, group);
  return (x, z) => {
    const heights: number[] = [];
    for (const triangle of bins.get(`${Math.floor(x / BIN)},${Math.floor(z / BIN)}`) ?? []) {
      const height = triangleHeight(triangle, x, z);
      if (height !== undefined) heights.push(height);
    }
    return heights;
  };
}

/** Follows one surface along the path, so a bridge over the road is never picked up; short gaps are interpolated. */
function pathHeights(points: readonly (readonly [x: number, z: number])[], ground: Ground): { heights: number[]; missing: number } {
  const found = points.map(([x, z]) => ground(x, z));
  const first = found.find(heights => heights.length > 0);
  if (!first) throw new Error("path is not over the track");
  let previous = Math.min(...first);
  let since = 0;
  const sampled = found.map((heights, i) => {
    if (i > 0) since += Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]);
    if (heights.length === 0) return Number.NaN;
    const nearest = heights.reduce((best, y) => Math.abs(y - previous) < Math.abs(best - previous) ? y : best);
    if (Math.abs(nearest - previous) > MAX_LEDGE + MAX_GRADE * since) return Number.NaN;
    since = 0;
    previous = nearest;
    return nearest;
  });
  const known = sampled.flatMap((y, i) => Number.isNaN(y) ? [] : [i]);
  const count = sampled.length;
  const heights = sampled.map((y, i) => {
    if (!Number.isNaN(y)) return y;
    const after = known.find(k => k > i) ?? known[0]! + count;
    const before = known.findLast(k => k < i) ?? known.at(-1)! - count;
    const from = sampled[(before + count) % count]!;
    return from + (sampled[after % count]! - from) * (i - before) / (after - before);
  });
  return { heights, missing: count - known.length };
}

function firstGroup(tag: string, pattern: RegExp): string | undefined {
  return tag.match(pattern)?.[1];
}

function trackPathName(tag: string): string | undefined {
  return firstGroup(tag, /\sclass="([^"]*)"/)?.split(/\s+/).find(value => value === "left" || value === "right" || value === "center-line");
}

function withHeights(svg: string, ground: Ground, report: string[]): string {
  return svg.replace(/<path\b[^>]*>/g, tag => {
    const name = trackPathName(tag);
    const data = firstGroup(tag, /\sd="([^"]*)"/);
    if (!name || !data) return tag;
    const numbers = data.match(/-?[\d.]+/g)!.map(Number);
    const points = Array.from({ length: numbers.length / 2 }, (_, i) => [numbers[i * 2]!, numbers[i * 2 + 1]!] as const);
    const { heights, missing } = pathHeights(points, ground);
    if (missing > points.length * MAX_MISSING_SHARE) throw new Error(`${name}: ${missing} of ${points.length} points are off the track`);
    const step = Math.max(...heights.map((y, i) => Math.abs(y - heights[(i + 1) % heights.length]!)));
    report.push(`${name} ${Math.min(...heights).toFixed(1)}..${Math.max(...heights).toFixed(1)} m, largest step ${step.toFixed(2)}, filled ${missing}`);
    return tag.replace(/\sdata-heights="[^"]*"/, "").replace(/\sd="/, ` data-heights="${heights.map(y => y.toFixed(3)).join(" ")}" d="`);
  });
}

let failures = 0;
const maps = new Map(lmuTrackCatalog.map(({ id, boundariesSvg }) => [boundariesSvg, id]));
for (const [boundariesSvg, id] of maps) {
  try {
    const layout = findLmuLayout(index, id);
    if (!layout) throw new Error("layout is not installed");
    const file = resolve(assets, boundariesSvg);
    const report: string[] = [];
    const svg = withHeights(readFileSync(file, "utf8"), groundLookup(buildLmuVenue(parseCollisionMesh(readMasMember(layout.archive, layout.collision)))), report);
    if (report.length !== 3) throw new Error(`found ${report.length} of 3 track paths`);
    replaceGameFile(file, svg);
    console.log(`${id}: ${report.join("; ")}`);
  } catch (error) {
    failures++;
    console.error(`${id}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
console.log(`${maps.size} track maps, ${failures} failed`);
if (failures) process.exitCode = 1;
