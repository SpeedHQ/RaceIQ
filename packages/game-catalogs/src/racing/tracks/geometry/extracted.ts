import { getBundledTrackName, loadBundledPointCsv } from "../resolve-name";
import { loadNativeSvgRaceLine } from "@raceiq/shared/racing/tracks/geometry/native-svg";
import type { Point, TrackBoundary } from "@raceiq/shared/racing/tracks/geometry/types";

export interface ProviderTrackGeometry {
  leftEdge: Point[];
  rightEdge: Point[];
  centerLine: Point[] | null;
  pitLane: Point[] | null;
  raceLine: Point[] | null;
  additionalSections?: TrackBoundary["additionalSections"];
}

export function toProviderTrackGeometry(boundary: TrackBoundary | null, raceLine: Point[] | null): ProviderTrackGeometry | null {
  if (!boundary) return null;
  return {
    leftEdge: boundary.leftEdge,
    rightEdge: boundary.rightEdge,
    centerLine: boundary.centerLine ?? null,
    pitLane: boundary.pitLane,
    raceLine,
    ...(boundary.additionalSections ? { additionalSections: boundary.additionalSections } : {}),
  };
}

export function ordinalFromTrackId(trackId: string): number | null {
  if (!trackId) return null;
  const ordinal = Number(trackId);
  return Number.isInteger(ordinal) ? ordinal : null;
}

/** Reference racing line for games addressing tracks by numeric ordinal: native SVG racing line, else bundled CSV. */
export function getOrdinalRaceLine(trackId: string, gameId: string, nativeSvgRaceLine: boolean): Point[] | null {
  const ordinal = ordinalFromTrackId(trackId);
  if (ordinal === null) return null;
  const name = nativeSvgRaceLine ? getBundledTrackName(gameId, ordinal) : undefined;
  return (name ? loadNativeSvgRaceLine(gameId, name) : null) ?? loadBundledPointCsv(ordinal, gameId, "raceline");
}

/** Length in metres summed along an outline; null when it has fewer than two points (never guess a length). */
export function outlineLengthMeters(outline: Point[] | null | undefined): number | null {
  if (!outline || outline.length < 2) return null;
  let length = 0;
  for (let i = 1; i < outline.length; i++) {
    length += Math.hypot(outline[i].x - outline[i - 1].x, outline[i].z - outline[i - 1].z);
  }
  return length;
}
