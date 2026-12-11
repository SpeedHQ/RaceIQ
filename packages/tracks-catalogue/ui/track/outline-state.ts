import type { PitLine, TrackOutline } from "../../contracts/host";
import type { Point } from "../../contracts/types";

/** A track outline response flattened into what the map canvas draws. */
export interface ParsedTrackOutline {
  points: Point[] | null;
  pitLines: PitLine[];
  flipX: boolean;
  flipZ: boolean;
}

export const NO_TRACK_OUTLINE: ParsedTrackOutline = { points: null, pitLines: [], flipX: false, flipZ: false };

/** Accepts the bare point array or the object form; anything else means no outline. */
export function parseTrackOutline(data: TrackOutline | null | undefined): ParsedTrackOutline {
  if (Array.isArray(data)) return { points: data, pitLines: [], flipX: false, flipZ: false };
  if (data?.points && Array.isArray(data.points)) {
    return { points: data.points, pitLines: Array.isArray(data.pitLines) ? data.pitLines : [], flipX: data.flipX ?? false, flipZ: data.flipZ ?? false };
  }
  return NO_TRACK_OUTLINE;
}
