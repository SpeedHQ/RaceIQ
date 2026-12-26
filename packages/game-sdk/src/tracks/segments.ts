import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import { shiftSegments } from "@raceiq/shared/racing/tracks/segment-shift";
import { loadLabelledSegments, trackGeometrySource } from "@raceiq/shared/racing/tracks/storage/meta";
import { tryGetServerGame } from "../games/registry";

/** Lap-start shift for a layout's segments; 0 when they were measured in this game. */
export function trackSegmentOffset(slug: string, gameId: string, trackId: string): number {
  const offset = tryGetServerGame(gameId)?.trackGeometry?.sharedSegmentOffset?.(trackId);
  return offset && trackGeometrySource(slug, gameId) !== gameId ? offset : 0;
}

/** A layout's labelled segments, measured from the lap start this game uses on this track. */
export function loadTrackSegments(slug: string, gameId: string, trackId: string): NamedSegment[] {
  return shiftSegments(loadLabelledSegments(slug, gameId), trackSegmentOffset(slug, gameId, trackId));
}
