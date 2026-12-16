import type { TrackGeometry, TrackGeometryProvider, TrackRouteSegments } from "@raceiq/game-sdk/games/types";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { TimeAttackRoute } from "@raceiq/game-ac-evo-metadata/racing/free-roam/types";
import { loadBundledPointCsvByName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import { toProviderTrackGeometry } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import { loadAccSvgBoundaryByName } from "@raceiq/shared/racing/tracks/geometry/acc-svg";
import { loadAcEvoSvgBoundaryByName } from "@raceiq/shared/racing/tracks/geometry/ac-evo-svg";
import type { Point, TrackBoundary } from "@raceiq/shared/racing/tracks/geometry/types";
import { findAcEvoFreeRoamRoute, timeAttackRouteFacts } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import { AC_EVO_FREE_ROAM_MAPS, getAcEvoSharedTrackName } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { isAcEvoTouristLayout, parseAcEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";

function raceLineFor(trackId: string): Point[] | null {
  const name = getAcEvoSharedTrackName(trackId);
  return name ? loadBundledPointCsvByName(name, "ac-evo", "raceline") : null;
}

function findFreeRoamRoute(trackId: string, routeId: string | undefined, caseInsensitive: boolean) {
  const map = AC_EVO_FREE_ROAM_MAPS.find((entry) => caseInsensitive ? entry.id.toLowerCase() === trackId.toLowerCase() : entry.id === trackId);
  return { map, route: map && routeId ? findAcEvoFreeRoamRoute(map.key, routeId)?.route : undefined };
}

/** Resolve curated boundaries by native AC Evo identity without ordinal translation. */
function nativeBoundaries(trackId: string): TrackBoundary | null {
  if (isAcEvoTouristLayout(parseAcEvoTrackId(trackId))) return null;
  const name = getAcEvoSharedTrackName(trackId);
  if (!name) return null;
  return loadAcEvoSvgBoundaryByName(name) ?? loadAccSvgBoundaryByName(name);
}

function freeRoamRouteSegments(route: TimeAttackRoute): TrackRouteSegments {
  const { lengthM, segments } = timeAttackRouteFacts(route);
  let straightNum = 0;
  const named = segments.map((segment): NamedSegment => ({
    type: segment.kind,
    name: segment.kind === "corner" ? `T${segment.number}` : `S${++straightNum}`,
    ...(segment.direction ? { direction: segment.direction } : {}),
    ...(segment.number !== undefined ? { number: segment.number } : {}),
    startFrac: segment.startM / lengthM,
    endFrac: segment.endM / lengthM,
  }));
  return { segments: named, totalDist: lengthM, source: "route" };
}

function nativeOutline(trackId: string, sharedName: string | undefined): Point[] | null {
  if (!trackId) return null;
  const catalogName = getAcEvoSharedTrackName(trackId);
  if (!catalogName) return null;
  const name = sharedName ?? catalogName;
  return loadBundledPointCsvByName(name, "ac-evo", "centerline")
    ?? loadAccSvgBoundaryByName(name)?.centerLine
    ?? null;
}

export const acEvoTrackGeometry: TrackGeometryProvider = {
  boundaries(trackId, options): TrackGeometry | null {
    if (!trackId) return null;
    const { map, route } = findFreeRoamRoute(trackId, options?.routeId, false);
    if (map) {
      return route ? { leftEdge: route.leftEdge, rightEdge: route.rightEdge, centerLine: route.path, raceLine: null, pitLane: null } : null;
    }
    const boundary = nativeBoundaries(trackId);
    return boundary ? toProviderTrackGeometry(boundary, raceLineFor(trackId)) : null;
  },
  outline(trackId, options) {
    if (options?.routeId) return findFreeRoamRoute(trackId, options.routeId, true).route?.path ?? null;
    return nativeOutline(trackId, options?.sharedName);
  },
  routeSegments(trackId, routeId) {
    const map = AC_EVO_FREE_ROAM_MAPS.find((candidate) => candidate.id === trackId);
    if (!map) return undefined;
    const route = routeId ? findAcEvoFreeRoamRoute(map.key, routeId)?.route : undefined;
    return route ? freeRoamRouteSegments(route) : { segments: [] };
  },
  outlineDetails(trackId, options) {
    if (options?.routeId) {
      const path = findFreeRoamRoute(trackId, options.routeId, true).route?.path;
      return path ? { points: path, closed: false, source: "free-roam-route" } : null;
    }
    const source = parseAcEvoTrackId(trackId);
    if (!source) return null;
    if (!isAcEvoTouristLayout(source)) return undefined;
    return { points: [], closed: false, source: "none" };
  },
  raceLine(trackId) {
    return trackId ? raceLineFor(trackId) : null;
  },
};
