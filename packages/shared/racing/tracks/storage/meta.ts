import { resolve } from "node:path";
import { activeCatalogDir, borrowedTracksDir, sharedTracksDir } from "../../../platform/runtime/game-catalog";
import { joinSegments } from "../curation/join";
import type { TrackFacts } from "../facts";
import type { TrackGeometry } from "../geometry";
import type { NamedSegment } from "../named-segments";
import type { TrackSectors } from "../sectors";
import type { Point } from "../geometry/types";
import { readDataFile } from "./files";
import { GEOMETRY_FALLBACKS } from "./geometry-fallbacks";
import { savePackRepositoryFile } from "./pack-repository";
import { loadAccSvgBoundaryByName } from "../geometry/acc-svg";
import { loadAcEvoCenterLineByName } from "../geometry/ac-evo-svg";
import { loadNativeSvgBoundary, numberedTrackSlug } from "../geometry/native-svg";

const factsCache = new Map<string, TrackFacts | null>();
const geometryCache = new Map<string, TrackGeometry | null>();
const geometrySourceCache = new Map<string, string>();

/**
 * Load a layout's physical facts by slug. Turn names and numbers are properties
 * of the circuit, identical for every game that ships it; `gameId` only selects
 * the version of the file, because each installed pack carries its own copy.
 * Geometry is what varies per game — see `loadTrackGeometry`.
 */
export function loadTrackFacts(slug: string, gameId?: string): TrackFacts | null {
  if (!slug) return null;
  const cacheKey = `${gameId ?? ""}:${slug}`;
  const hit = factsCache.get(cacheKey);
  if (hit !== undefined) return hit;
  const content = readDataFile(resolve(sharedTracksDir(slug, gameId), "meta", `${slug}.json`));
  let parsed: TrackFacts | null = null;
  if (content) {
    try {
      parsed = JSON.parse(content) as TrackFacts;
    } catch {
      parsed = null;
    }
  }
  factsCache.set(cacheKey, parsed);
  return parsed;
}

/** Load one game's segment fractions for a layout, falling back when compatible. */
export function loadTrackGeometry(slug: string, gameId: string): TrackGeometry | null {
  if (!slug || !gameId) return null;
  const cacheKey = `${gameId}:${slug}`;
  const hit = geometryCache.get(cacheKey);
  if (hit !== undefined) return hit;

  let parsed: TrackGeometry | null = null;
  for (const candidate of [
    gameId,
    ...(GEOMETRY_FALLBACKS[gameId] ?? []),
  ]) {
    const folder = candidate === gameId ? resolve(activeCatalogDir(gameId), "tracks") : borrowedTracksDir(gameId, candidate);
    const content = readDataFile(resolve(folder, `${slug}-segments.json`));
    if (!content) continue;
    try {
      parsed = JSON.parse(content) as TrackGeometry;
      geometrySourceCache.set(cacheKey, candidate);
      break;
    } catch {
      parsed = null;
    }
  }
  geometryCache.set(cacheKey, parsed);
  return parsed;
}

/** The game whose curated geometry `loadTrackGeometry` selects for a layout. */
export function trackGeometrySource(slug: string, gameId: string): string | null {
  return loadTrackGeometry(slug, gameId) ? geometrySourceCache.get(`${gameId}:${slug}`) ?? null : null;
}

/** Centerline using the same lap origin as the selected segment geometry. */
export function loadTrackGeometryCenterline(slug: string, gameId: string): Point[] | null {
  const source = trackGeometrySource(slug, gameId);
  if (!source) return null;
  if (source === "acc") return loadAccSvgBoundaryByName(slug)?.centerLine ?? null;
  if (source === "ac-evo") return loadAcEvoCenterLineByName(slug);
  // A pack that borrows a Forza track stores it under the plain slug.
  const numbered = source === "fm-2023" && !loadNativeSvgBoundary(source, slug) ? numberedTrackSlug(source, slug) : null;
  const points = loadNativeSvgBoundary(source, numbered ?? slug)?.centerLine;
  return points && points.length >= 20 ? points : null;
}

/**
 * The one place labelled segments come from: this game's fractions carrying
 * the layout's shared names. Returns [] when the game has no geometry for the
 * layout, so callers fall through to their own auto-detection. The only
 * cross-game fallbacks are the compatible layouts documented above.
 */
export function loadLabelledSegments(slug: string, gameId: string): NamedSegment[] {
  const facts = loadTrackFacts(slug, gameId);
  const geometry = loadTrackGeometry(slug, gameId);
  if (!facts || !geometry) return [];
  return joinSegments(facts, geometry);
}

/** Sector boundaries for a layout in one game's lap fractions. */
export function loadTrackSectorsFor(slug: string, gameId: string): (TrackSectors & { source?: string }) | undefined {
  return loadTrackGeometry(slug, gameId)?.sectors;
}

let segmentsRevision = 0;

/** Changes whenever this process saves track facts or geometry; lets owners of other threads notice their copies are stale. */
export function trackSegmentsRevision(): number {
  return segmentsRevision;
}

/** Marks results derived from track files as stale after those files change on disk. */
export function invalidateTrackSegments(): void {
  segmentsRevision++;
}

/** Write a layout's facts to the pack repository clone and keep the in-process cache coherent. */
export function saveTrackFacts(slug: string, facts: TrackFacts): void {
  if (!slug) throw new Error("saveTrackFacts: slug required");
  savePackRepositoryFile({ kind: "facts", slug }, `${JSON.stringify(facts, null, 2)}\n`);
  for (const key of factsCache.keys()) if (key.endsWith(`:${slug}`)) factsCache.delete(key);
  segmentsRevision++;
}

/** Write one game's geometry for a layout to the pack repository clone and keep the cache coherent. */
export function saveTrackGeometry(slug: string, gameId: string, geometry: TrackGeometry): void {
  if (!slug || !gameId) throw new Error("saveTrackGeometry: slug and gameId required");
  savePackRepositoryFile({ kind: "geometry", slug, gameId }, `${JSON.stringify(geometry, null, 2)}\n`);
  geometryCache.set(`${gameId}:${slug}`, geometry);
  geometrySourceCache.set(`${gameId}:${slug}`, gameId);
  segmentsRevision++;
}
