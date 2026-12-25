import type { TrackOutline } from "../../contracts/tracks";
import type { PitLine } from "@raceiq/shared/racing/tracks/track-info";
import type { Point } from "@raceiq/shared/racing/tracks/track-info";

/** A track outline response flattened into what the map canvas draws. */
interface ParsedTrackOutline {
  points: Point[] | null;
  pitLines: PitLine[];
}

const NO_TRACK_OUTLINE: ParsedTrackOutline = { points: null, pitLines: [] };

/** Accepts the bare point array or the object form; anything else means no outline. */
export function parseTrackOutline(data: TrackOutline | null | undefined): ParsedTrackOutline {
  if (Array.isArray(data)) return { points: data, pitLines: [] };
  if (data?.points && Array.isArray(data.points)) {
    return { points: data.points, pitLines: Array.isArray(data.pitLines) ? data.pitLines : [] };
  }
  return NO_TRACK_OUTLINE;
}
