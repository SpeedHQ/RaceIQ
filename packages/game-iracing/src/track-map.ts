import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { getIRacingOvalDirection, getIRacingTrack } from "@raceiq/game-iracing-metadata/racing/tracks/catalogs/iracing";
import { gameCatalogDir, USER_TRACKS_DIR } from "@raceiq/shared/platform/runtime/data-paths";
import { parseIRacingActiveSvg, parseIRacingPitRoadSvg, type IRacingSvgTrackMap } from "./track-map-svg";

interface CachedMapFile extends Omit<IRacingSvgTrackMap, "pitLines" | "startFinishAligned" | "forwardDirectionKnown" | "ribbonEdges"> {
  version: 5;
  mapUrl: string;
  pitLines?: IRacingSvgTrackMap["pitLines"];
  startFinishAligned?: boolean;
  forwardDirectionKnown?: boolean;
  ribbonEdges?: IRacingSvgTrackMap["ribbonEdges"];
}

interface CachedMapResult {
  map: IRacingSvgTrackMap;
  hasPitLineLayer: boolean;
  hasRibbonLayer: boolean;
}

export const IRACING_MAP_CACHE_VERSION = 5;
const FETCH_TIMEOUT_MS = 4_000;
const PUBLIC_MAP_PREFIX =
  "https://members-assets.iracing.com/public/track-maps/";
const memoryCache = new Map<number, Promise<IRacingSvgTrackMap | null>>();

function cachePath(ordinal: number): string {
  return resolve(
    USER_TRACKS_DIR,
    "iracing",
    "official-svg",
    `${ordinal}.json`,
  );
}

function bundledCachePath(ordinal: number): string {
  return resolve(gameCatalogDir("iracing"), "track-maps", `${ordinal}.json`);
}

function readCachedMap(ordinal: number, mapUrl: string): CachedMapResult | null {
  let incomplete: CachedMapResult | null = null;
  for (const path of [cachePath(ordinal), bundledCachePath(ordinal)]) {
    if (!existsSync(path)) continue;
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as CachedMapFile;
      const valid = parsed.version === IRACING_MAP_CACHE_VERSION && parsed.mapUrl === mapUrl && Array.isArray(parsed.points) && parsed.points.length >= 20 && Array.isArray(parsed.labels);
      if (!valid) continue;
      const hasPitLineLayer = Array.isArray(parsed.pitLines);
      const hasRibbonLayer = parsed.ribbonEdges === null || (
        Array.isArray(parsed.ribbonEdges?.leftEdge) && Array.isArray(parsed.ribbonEdges?.rightEdge)
        && parsed.ribbonEdges.leftEdge.length === parsed.points.length
        && parsed.ribbonEdges.rightEdge.length === parsed.points.length
        && parsed.ribbonEdges.leftEdge.every(({ x, z }) => Number.isFinite(x) && Number.isFinite(z))
        && parsed.ribbonEdges.rightEdge.every(({ x, z }) => Number.isFinite(x) && Number.isFinite(z))
      );
      const cached: CachedMapResult = {
        map: {
          points: parsed.points,
          labels: parsed.labels,
          pitLines: hasPitLineLayer ? parsed.pitLines! : [],
          startFinishAligned: parsed.startFinishAligned === true,
          forwardDirectionKnown: parsed.forwardDirectionKnown === true,
          ribbonEdges: hasRibbonLayer ? parsed.ribbonEdges ?? null : null,
        },
        hasPitLineLayer,
        hasRibbonLayer,
      };
      if (hasPitLineLayer && hasRibbonLayer) return cached;
      incomplete ??= cached;
    } catch {
      continue;
    }
  }
  return incomplete;
}

function writeCachedMap(ordinal: number, mapUrl: string, map: IRacingSvgTrackMap, includePitLines = true): void {
  const path = cachePath(ordinal);
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      JSON.stringify({
        version: IRACING_MAP_CACHE_VERSION,
        mapUrl,
        points: map.points,
        labels: map.labels,
        ...(includePitLines && { pitLines: map.pitLines }),
        startFinishAligned: map.startFinishAligned,
        forwardDirectionKnown: map.forwardDirectionKnown,
        ribbonEdges: map.ribbonEdges,
      } satisfies CachedMapFile),
    );
  } catch (error) {
    console.warn(`[iRacing Map] Could not cache track ${ordinal}:`, error);
  }
}

async function fetchSvg(url: string): Promise<string | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": "RaceIQ iRacing track map" },
      signal: controller.signal,
    });
    return response.ok ? response.text() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export function orientIRacingOvalMap(map: IRacingSvgTrackMap, direction: "left" | "right"): IRacingSvgTrackMap {
  let signedArea = 0;
  for (let index = 0; index < map.points.length; index++) {
    const point = map.points[index];
    const next = map.points[(index + 1) % map.points.length];
    signedArea += point.x * next.z - next.x * point.z;
  }
  if ((signedArea > 0) === (direction === "right")) return map.forwardDirectionKnown ? map : { ...map, forwardDirectionKnown: true };
  const reverse = <T>(points: T[]) => [points[0], ...points.slice(1).reverse()];
  return {
    ...map, points: reverse(map.points), forwardDirectionKnown: true,
    ribbonEdges: map.ribbonEdges ? { leftEdge: reverse(map.ribbonEdges.rightEdge), rightEdge: reverse(map.ribbonEdges.leftEdge) } : null,
  };
}

async function loadMap(ordinal: number): Promise<IRacingSvgTrackMap | null> {
  const track = getIRacingTrack(ordinal);
  if (!track) return null;
  const mapUrl = track.mapUrl;
  if (!mapUrl.startsWith(PUBLIC_MAP_PREFIX)) return null;
  const direction = getIRacingOvalDirection(ordinal);
  const orient = (map: IRacingSvgTrackMap) => direction
    ? orientIRacingOvalMap(map, direction)
    : map;
  const cached = readCachedMap(ordinal, mapUrl);
  if (cached?.hasPitLineLayer && cached.hasRibbonLayer && cached.map.startFinishAligned && (cached.map.forwardDirectionKnown || direction)) return orient(cached.map);
  if (cached?.hasRibbonLayer && cached.map.startFinishAligned && (cached.map.forwardDirectionKnown || direction)) {
    const pitRoadSvg = track.pitMapUrl ? await fetchSvg(track.pitMapUrl) : null;
    const upgraded = { ...cached.map, pitLines: pitRoadSvg ? parseIRacingPitRoadSvg(pitRoadSvg) : [] };
    if (pitRoadSvg || !track.pitMapUrl) writeCachedMap(ordinal, mapUrl, upgraded);
    else memoryCache.delete(ordinal);
    return orient(upgraded);
  }
  const layerUrl = (name: string) => new URL(name, mapUrl).href;
  const [activeSvg, startFinishSvg, turnsSvg, pitRoadSvg] = await Promise.all([
    fetchSvg(mapUrl),
    fetchSvg(track.startFinishMapUrl || layerUrl("start-finish.svg")),
    fetchSvg(track.turnsMapUrl || layerUrl("turns.svg")),
    track.pitMapUrl ? fetchSvg(track.pitMapUrl) : null,
  ]);
  const map = activeSvg ? parseIRacingActiveSvg(activeSvg, startFinishSvg, turnsSvg, pitRoadSvg) : null;
  if (!map) {
    // Proxies and captive portals can answer 200 with non-SVG bodies; keep the bundled map.
    memoryCache.delete(ordinal);
    return cached ? orient(cached.map) : null;
  }
  const oriented = orient(map);
  writeCachedMap(ordinal, mapUrl, oriented, !!pitRoadSvg || !track.pitMapUrl);
  if ((!pitRoadSvg && track.pitMapUrl) || !oriented.startFinishAligned || !oriented.forwardDirectionKnown) memoryCache.delete(ordinal);
  return oriented;
}

/** Resolve and memoize one exact iRacing layout's official SVG map. */
export function getIRacingSvgTrackMap(
  ordinal: number,
): Promise<IRacingSvgTrackMap | null> {
  const existing = memoryCache.get(ordinal);
  if (existing) return existing;
  const pending = loadMap(ordinal);
  memoryCache.set(ordinal, pending);
  pending.then((map) => {
    // Do not pin transient network failures for the lifetime of the server.
    if (!map) memoryCache.delete(ordinal);
  });
  return pending;
}
