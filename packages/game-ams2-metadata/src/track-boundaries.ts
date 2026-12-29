import { resolve } from "node:path";
import { createPackCache, gamePackFile } from "@raceiq/shared/platform/runtime/asset-packs";
import { gameAssetsDir } from "@raceiq/shared/platform/runtime/data-paths";
import { readDataFile } from "@raceiq/shared/racing/tracks/storage/files";
import type { Point, TrackBoundary } from "@raceiq/shared/racing/tracks/geometry/types";
import { getAMS2CatalogTrack, getAMS2DiscoveredTrackName, getAMS2TrackLength } from "./index";

interface LayoutEntry { layout: string; trackSvg: string; lengthM: number }
let catalog: LayoutEntry[] | undefined;
const geometryCache = createPackCache<string, TrackBoundary>("ams2");
// Saved Cordoba recordings report 3655.272705 m and follow this archive's
// native geometry. GP (4055 m) and National (2278 m) are different layouts.
const verifiedAliases: Readonly<Record<string, string>> = {
  "cordoba - cordoba_international": "Cordoba",
};

/** Exact variation or explicitly verified full-name alias; no fuzzy guesses. */
export function matchAMS2Layout<T extends { layout: string; lengthM: number }>(name: string, lengthM: number | undefined, entries: T[]): T | null {
  const variation = name.split(" - ").at(-1)?.trim();
  if (!variation) return null;
  const layout = Object.hasOwn(verifiedAliases, name.trim().toLowerCase()) ? verifiedAliases[name.trim().toLowerCase()] : variation;
  const matches = entries.filter(entry => entry.layout.toLowerCase() === layout.toLowerCase());
  if (matches.length !== 1) return null;
  const match = matches[0];
  if (lengthM !== undefined && (!Number.isFinite(lengthM) || lengthM <= 0 || Math.abs(match.lengthM - lengthM) > match.lengthM * 0.01)) return null;
  return match;
}

/** Read the extraction contract's absolute, closed polylines without fitting or resampling. */
export function parseAMS2TrackSvg(svg: string): TrackBoundary | null {
  if (/\btransform\s*=/.test(svg)) return null;
  const number = "[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?";
  const polyline = new RegExp(`^M\\s+${number}\\s+${number}(?:\\s+L\\s+${number}\\s+${number})*\\s+Z$`);
  const paths = [...svg.matchAll(/<path\b([^>]*?)\bd="([^"]*)"([^>]*)>/gs)];
  const read = (id: string): Point[] | null => {
    const matches = paths.filter(([, before, , after]) => `${before} ${after}`.match(/\bid="([^"]*)"/)?.[1] === id);
    if (matches.length !== 1) return null;
    const d = matches[0]![2];
    if (!polyline.test(d)) return null;
    const values = d.match(new RegExp(number, "g"))!.map(Number);
    if (values.length < 6 || values.some(value => !Number.isFinite(value))) return null;
    const points: Point[] = [];
    for (let index = 0; index < values.length; index += 2) points.push({ x: values[index]!, z: values[index + 1]! });
    const first = points[0]!, last = points.at(-1)!;
    if (last.x !== first.x || last.z !== first.z) points.push({ ...first });
    return points;
  };
  const leftEdge = read("left"), rightEdge = read("right"), centerLine = read("center-line");
  return leftEdge && rightEdge && centerLine ? { leftEdge, rightEdge, centerLine, pitLane: null } : null;
}

function layoutCatalog(): LayoutEntry[] | null {
  if (catalog) return catalog;
  const content = readDataFile(resolve(gameAssetsDir("ams2"), "tracks.json"));
  if (!content) return null;
  const data = JSON.parse(content);
  if (data.schemaVersion !== 1 || !Array.isArray(data.tracks) || !data.tracks.every((entry: LayoutEntry) => typeof entry.layout === "string" && typeof entry.trackSvg === "string" && /^tracks\/[a-z0-9-]+\.track\.svg$/.test(entry.trackSvg) && Number.isFinite(entry.lengthM) && entry.lengthM > 0)) return null;
  catalog = data.tracks as LayoutEntry[];
  return catalog;
}

/** Every layout the bundled SVG catalogue ships, whether or not a track ordinal maps to it yet. */
export function getAMS2Layouts(): string[] {
  try { return layoutCatalog()?.map(entry => entry.layout) ?? []; } catch { return []; }
}

/** The SVG layout a track ordinal's edges come from. */
export function getAMS2TrackLayout(ordinal: number): string | null {
  try {
    const entries = layoutCatalog();
    const name = getAMS2CatalogTrack(String(ordinal))?.geometryLayout ?? getAMS2DiscoveredTrackName(ordinal);
    if (!entries || !name) return null;
    return matchAMS2Layout(name, getAMS2TrackLength(ordinal), entries)?.layout ?? null;
  } catch { return null; }
}

function loadLayoutBoundaries(layout: string): TrackBoundary | null {
  const match = layoutCatalog()?.find(entry => entry.layout === layout);
  const file = match ? gamePackFile("ams2", match.trackSvg) : null;
  const content = file && readDataFile(file);
  return content ? parseAMS2TrackSvg(content) : null;
}

/** SVG road-corridor references for one catalogue layout, in native X/Z telemetry space. */
export function getAMS2LayoutBoundaries(layout: string): TrackBoundary | null {
  try {
    return structuredClone(geometryCache.resolve(layout, () => loadLayoutBoundaries(layout)));
  } catch { return null; }
}

/** SVG road-corridor references in the same native X/Z space as telemetry. */
export function getAMS2TrackBoundaries(ordinal: number): TrackBoundary | null {
  const layout = getAMS2TrackLayout(ordinal);
  return layout ? getAMS2LayoutBoundaries(layout) : null;
}
