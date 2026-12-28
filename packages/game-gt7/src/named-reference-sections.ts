import { detectCornerRegions } from "@raceiq/shared/racing/tracks/curation/segment-align-detect";
import { alignSegments } from "@raceiq/shared/racing/tracks/curation/segment-align-match";
import type { TrackFacts } from "@raceiq/shared/racing/tracks/facts";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";

/**
 * Tsukuba's operator names the Course 2000 sections, but does not assign a
 * unique numeral to every geometric apex. GT7 publishes eight turns; the
 * surveyed bundle contains twelve unnamed apex markers. See the track-data
 * notices. Use the operator names while retaining the detector's estimated
 * boundaries and never publish internal alignment indexes as official turns.
 */
const tsukubaSections = [
  { name: "First Corner", direction: "right", apexMeters: 263 },
  { name: "S-Curve (left)", direction: "left", apexMeters: 449 },
  { name: "S-Curve (right)", direction: "right", apexMeters: 528 },
  { name: "First Hairpin", direction: "left", apexMeters: 636 },
  { name: "Dunlop", direction: "right", apexMeters: 823 },
  { name: "80R / 170R", direction: "left", apexMeters: 968 },
  { name: "Second Hairpin", direction: "right", apexMeters: 1218 },
  { name: "Final Corner", direction: "right", apexMeters: 1868 },
] as const;

/** Refuse to relabel if a path revision no longer aligns to the named sections. */
export function namedGT7Sections(trackId: string, points: { x: number; z: number }[]): { segments: NamedSegment[]; totalDist: number } | null {
  if (trackId !== "f18da2") return null;
  // Unlike generic auto detection, the named S bends justify retaining weak
  // regions. Their positions are cross-checked against the surveyed apexes.
  const { corners, totalDist } = detectCornerRegions(points);
  if (corners.length !== tsukubaSections.length || !corners.every((corner, i) =>
    corner.direction === tsukubaSections[i]!.direction &&
    Math.abs(corner.apexFrac * totalDist - tsukubaSections[i]!.apexMeters) < 60
  )) return null;
  const facts: TrackFacts = {
    slug: "tsukuba-circuit", track: "tsukuba-circuit", layout: "full", layoutName: "Course 2000", name: "Tsukuba Circuit",
    corners: tsukubaSections.map(({ name, direction }, i) => ({ number: i + 1, name, direction })),
  };
  const result = alignSegments(corners, facts, totalDist);
  if (!result.ok || result.cost !== 0) return null;
  return {
    totalDist,
    segments: result.segments.map(({ number: _number, covers: _covers, ...segment }) =>
      segment.type === "corner" ? { ...segment, estimated: true } : segment),
  };
}
