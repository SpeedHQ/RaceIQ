import type { TrackGeometry, TrackGeometryProvider, TrackRouteSegments } from "@raceiq/game-sdk/games/types";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { TimeAttackRoute } from "@raceiq/game-ac-evo-metadata/racing/free-roam/types";
import { loadBundledPointCsvByName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import { toProviderTrackGeometry } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import { getRecordedOutlineById } from "@raceiq/game-catalogs/racing/tracks/recording/outlines";
import { applyAlignment, computeAlignment } from "@raceiq/shared/racing/tracks/geometry/points";
import { loadAccSvgBoundaryByName } from "@raceiq/shared/racing/tracks/geometry/acc-svg";
import { loadAcEvoSvgBoundaryByName } from "@raceiq/shared/racing/tracks/geometry/ac-evo-svg";
import type { Point, TrackBoundary } from "@raceiq/shared/racing/tracks/geometry/types";
import { findAcEvoFreeRoamRoute, timeAttackRouteFacts } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import { AC_EVO_FREE_ROAM_MAPS, getAcEvoSharedTrackName } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { isAcEvoTouristLayout, parseAcEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";

/** Tourist shares Nordschleife world coordinates, but not its lap origin or closing section. */
function trimTouristBoundary(boundary: TrackBoundary, route: Point[]): TrackBoundary | null {
  const count = Math.min(boundary.leftEdge.length, boundary.rightEdge.length);
  if (count < 10 || route.length < 10) return null;
  const center = Array.from({ length: count }, (_, index) => ({
    x: (boundary.leftEdge[index].x + boundary.rightEdge[index].x) / 2,
    z: (boundary.leftEdge[index].z + boundary.rightEdge[index].z) / 2,
  }));
  function nearest(point: Point): number {
    let best = -1;
    let distanceSquared = 15 * 15;
    for (let index = 0; index < count; index++) {
      // Recorded Tourist routes contain normalized telemetry X; extracted edges contain raw game X.
      const distance = (-point.x - center[index].x) ** 2 + (point.z - center[index].z) ** 2;
      if (distance < distanceSquared) {
        best = index;
        distanceSquared = distance;
      }
    }
    return best;
  }
  const cumulative = [0];
  for (let index = 1; index < count; index++) {
    cumulative.push(cumulative[index - 1] + Math.hypot(center[index].x - center[index - 1].x, center[index].z - center[index - 1].z));
  }
  const circuitLength = cumulative[count - 1] + Math.hypot(center[0].x - center[count - 1].x, center[0].z - center[count - 1].z);
  let previous = -1;
  let runStart = -1;
  let runLength = 0;
  let bestStart = -1;
  let bestEnd = -1;
  let bestLength = 0;
  let routeLength = 0;
  const runs: { start: number; end: number; length: number }[] = [];
  // Bundled edges include the GP detour. Preserve supported runs without bridging the missing connector.
  for (let index = 0; index < route.length; index++) {
    const current = nearest(route[index]);
    const step = index > 0 ? Math.hypot(route[index].x - route[index - 1].x, route[index].z - route[index - 1].z) : 0;
    routeLength += step;
    const edgeStep = current >= 0 && previous >= 0
      ? (cumulative[current] - cumulative[previous] + circuitLength) % circuitLength
      : Infinity;
    if (current < 0 || previous < 0 || edgeStep > step * 2 + 30) {
      if (runStart >= 0 && previous >= 0 && runLength > 20) runs.push({ start: runStart, end: previous, length: runLength });
      runStart = current;
      runLength = 0;
    } else {
      runLength += step;
    }
    if (runLength > bestLength) {
      bestLength = runLength;
      bestStart = runStart;
      bestEnd = current;
    }
    previous = current;
  }
  if (runStart >= 0 && previous >= 0 && runLength > 20) runs.push({ start: runStart, end: previous, length: runLength });
  if (bestStart < 0 || bestEnd < 0 || bestStart === bestEnd || routeLength <= 0 || bestLength / routeLength < 0.9) return null;
  function clip(start: number, end: number): TrackBoundary {
    const leftEdge: Point[] = [];
    const rightEdge: Point[] = [];
    const centerLine: Point[] = [];
    for (let index = start; ; index = (index + 1) % count) {
      leftEdge.push(boundary.leftEdge[index]);
      rightEdge.push(boundary.rightEdge[index]);
      centerLine.push(center[index]);
      if (index === end) break;
    }
    return { leftEdge, rightEdge, centerLine, pitLane: null };
  }
  function length(points: Point[]): number {
    let result = 0;
    for (let index = 1; index < points.length; index++) {
      result += Math.hypot(points[index].x - points[index - 1].x, points[index].z - points[index - 1].z);
    }
    return result;
  }
  const primary = clip(bestStart, bestEnd);
  if (Math.abs(length(primary.centerLine!) / bestLength - 1) > 0.1) return null;
  const additionalSections: NonNullable<TrackBoundary["additionalSections"]> = [];
  for (const run of runs) {
    if (run.start === bestStart && run.end === bestEnd) continue;
    const section = clip(run.start, run.end);
    if (Math.abs(length(section.centerLine!) / run.length - 1) <= 0.1) {
      additionalSections.push({ leftEdge: section.leftEdge, rightEdge: section.rightEdge });
    }
  }
  return { ...primary, additionalSections };
}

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
  const tourist = isAcEvoTouristLayout(parseAcEvoTrackId(trackId));
  const name = tourist ? "nordschleife" : getAcEvoSharedTrackName(trackId);
  if (!name) return null;
  // Native track limits are already in AC Evo world coordinates; never fit them to recorded laps.
  const native = loadAcEvoSvgBoundaryByName(name);
  const boundary: TrackBoundary | null = native ?? loadAccSvgBoundaryByName(name);
  const recordedCenterline = getRecordedOutlineById(trackId, "ac-evo");
  if (tourist) return boundary && recordedCenterline ? trimTouristBoundary(boundary, recordedCenterline) : null;
  if (native || !boundary || !recordedCenterline || !boundary.centerLine) return boundary;
  const alignment = computeAlignment(boundary.centerLine, recordedCenterline);
  if (!alignment) return boundary;
  return {
    ...boundary,
    leftEdge: boundary.leftEdge.map((point) => applyAlignment(point, alignment)),
    rightEdge: boundary.rightEdge.map((point) => applyAlignment(point, alignment)),
    centerLine: boundary.centerLine.map((point) => applyAlignment(point, alignment)),
    pitLane: boundary.pitLane?.map((point) => applyAlignment(point, alignment)) ?? null,
  };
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

function mirrorX(points: Point[]): Point[] {
  return points.map(({ x, z }) => ({ x: -x, z }));
}

function nativeOutline(trackId: string, sharedName: string | undefined): Point[] | null {
  if (!trackId) return null;
  const recorded = getRecordedOutlineById(trackId, "ac-evo");
  if (recorded) return recorded;
  const catalogName = getAcEvoSharedTrackName(trackId);
  if (!catalogName) return null;
  const name = sharedName ?? catalogName;
  return loadBundledPointCsvByName(name, "ac-evo", "centerline")
    ?? loadAccSvgBoundaryByName(name)?.centerLine
    ?? null;
}

export const acEvoTrackGeometry: TrackGeometryProvider = {
  catalogueFlip: { flipX: true, flipZ: false },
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
      return path ? { points: mirrorX(path), closed: false, source: "free-roam-route", recorded: false } : null;
    }
    const source = parseAcEvoTrackId(trackId);
    if (!source) return null;
    if (!isAcEvoTouristLayout(source)) return undefined;
    const outline = getRecordedOutlineById(trackId, "ac-evo");
    return {
      points: outline ? mirrorX(outline) : [],
      closed: false,
      source: outline ? "recorded" : "none",
      recorded: !!outline,
    };
  },
  raceLine(trackId) {
    return trackId ? raceLineFor(trackId) : null;
  },
};
