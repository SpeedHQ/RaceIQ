import type { TrackGeometryProvider } from "@raceiq/game-sdk/games/types";
import signaturesJson from "@raceiq/game-gt7-metadata/track-signatures.json";
import { autoTrackSegments } from "@raceiq/shared/racing/tracks/curation/generate";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import { namedGT7Sections } from "./named-reference-sections";

type Point = { x: number; z: number };
type Reference = { points: Point[]; segments?: { segments: NamedSegment[]; totalDist: number } };
const references = new Map<string, Reference | null>();

/** Signatures are captured simulator paths, not surveyed track edges or optimal racing lines.
 * Reject incomplete paths rather than drawing an arbitrary closing chord. */
function referenceFor(trackId: string): Reference | null {
  if (references.has(trackId)) return references.get(trackId) ?? null;
  const signature = signaturesJson.signatures.find((entry) => entry.id === trackId || entry.reverseId === trackId);
  const path = signature?.path;
  if (!signature || !path || path.length < 20 || !path.every(([x, z]) => Number.isFinite(x) && Number.isFinite(z))) return null;
  const points = path.map(([x, z]) => ({ x: x!, z: z! }));
  const first = points[0]!;
  const last = points.at(-1)!;
  const closure = Math.hypot(last.x - first.x, last.z - first.z);
  const length = points.slice(1).reduce((sum, point, index) => sum + Math.hypot(point.x - points[index]!.x, point.z - points[index]!.z), closure);
  if (closure > 50 || Math.abs(length - signature.lengthM) / signature.lengthM > 0.1 || length <= 0) return null;
  // Reverse lap retains the start/finish coordinate but follows the opposite direction.
  if (closure === 0) points.pop();
  if (signature.reverseId === trackId) points.splice(1, points.length - 1, ...points.slice(1).reverse());
  points.push({ ...first });
  const reference = { points };
  references.set(trackId, reference);
  return reference;
}

export const gt7TrackGeometry: TrackGeometryProvider = {
  boundaries: () => null,
  raceLine: () => null,
  outline: (trackId) => referenceFor(trackId)?.points ?? null,
  referenceSegments(trackId) {
    const reference = referenceFor(trackId);
    if (!reference) return null;
    if (!reference.segments) {
      const named = namedGT7Sections(trackId, reference.points);
      if (named) {
        reference.segments = named;
        return named;
      }
      const result = autoTrackSegments(reference.points);
      // A detected complex may encompass multiple official corners. Never assign turn numbers.
      let zone = 0;
      const segments = result.segments.map(({ number: _number, covers: _covers, ...segment }) =>
        segment.type === "corner"
          ? { ...segment, name: `Estimated zone ${++zone}`, estimated: true as const }
          : segment);
      reference.segments = { segments, totalDist: result.totalDist };
    }
    return reference.segments;
  },
};
