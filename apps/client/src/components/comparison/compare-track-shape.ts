import { useTrackOutline, useTrackSectors } from "@raceiq/client-platform/hooks/track-queries";
import type { SpectateSegment } from "@raceiq/lap-replay-contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import { useMemo } from "react";
import type { BoundaryData, Point } from "@/lib/comparison-utils";
import type { SegmentTiming } from "./CompareTrackMap";

type TrackOutline = ReturnType<typeof useTrackOutline>["data"];

function outlinePoints(outline: TrackOutline): Point[] | null {
  if (!outline) return null;
  if (Array.isArray(outline)) return outline;
  return Array.isArray(outline.points) ? outline.points : null;
}

function isPoint(value: unknown): value is Point {
  if (!value || typeof value !== "object") return false;
  return "x" in value && Number.isFinite(value.x) && "z" in value && Number.isFinite(value.z);
}
const isPointList = (value: unknown): value is Point[] => Array.isArray(value) && value.every(isPoint);

/** Track edges measured in the game's own map, with the middle between them as the center line. */
function ribbonBounds(outline: TrackOutline): BoundaryData | null {
  if (!outline || Array.isArray(outline) || !outline.ribbonEdges) return null;
  const { leftEdge, rightEdge } = outline.ribbonEdges;
  if (!isPointList(leftEdge) || !isPointList(rightEdge)) return null;
  if (leftEdge.length < 2 || leftEdge.length !== rightEdge.length) return null;
  const centerLine = leftEdge.map((left, index) => {
    const right = rightEdge[index]!;
    return { x: (left.x + right.x) / 2, z: (left.z + right.z) / 2 };
  });
  return { leftEdge, rightEdge, centerLine, pitLane: null, coordSystem: "official-map" };
}

/** Synthetic outline fallback: use aligned world positions when no track outline exists. */
function drivenOutline(comparison: ComparisonData | undefined): Point[] {
  if (!comparison) return [];
  const { distance, positionXA, positionZA } = comparison.traces;
  if (distance.length < 2) return [];
  const step = Math.max(1, Math.floor(distance.length / 400));
  const out: Point[] = [];
  for (let i = 0; i < distance.length; i += step) {
    const x = positionXA[i];
    const z = positionZA[i];
    if (Number.isFinite(x) && Number.isFinite(z) && (x !== 0 || z !== 0)) out.push({ x, z });
  }
  return out;
}

function segmentTime(times: number[], { startFrac, endFrac }: SpectateSegment): number {
  const n = times.length;
  const startIdx = Math.round(startFrac * (n - 1));
  const endIdx = Math.min(Math.round(endFrac * (n - 1)), n - 1);
  return Math.round((times[endIdx] - times[startIdx]) * 1000) / 1000;
}

const isUnnamedStraight = (name: string) => !name || /^S[\d?]*$/.test(name);

/** The time both laps take for each segment. Straights without a name of their own are numbered. */
function segmentTimes(segments: SpectateSegment[] | null, comparison: ComparisonData | undefined): SegmentTiming[] {
  if (!segments || segments.length === 0 || !comparison) return [];
  const { distance, elapsedTimeA, elapsedTimeB } = comparison.traces;
  if (distance.length < 10) return [];

  let straightNumber = 0;
  return segments.map((segment) => {
    if (segment.type === "straight") straightNumber++;
    return {
      name: segment.type === "straight" && isUnnamedStraight(segment.name) ? `S${straightNumber}` : segment.name,
      type: segment.type as "corner" | "straight",
      timeA: segmentTime(elapsedTimeA, segment),
      timeB: segmentTime(elapsedTimeB, segment),
      startFrac: segment.startFrac,
      endFrac: segment.endFrac,
    };
  });
}

/** The outline and segments of the selected track, with what both laps did on them. */
export function useCompareTrackShape(selectedTrack: string | null, gameId: GameId | null, comparison: ComparisonData | undefined) {
  const { data: outlineData } = useTrackOutline(selectedTrack ?? undefined, gameId);
  const projection = useMemo(() => outlineData && !Array.isArray(outlineData) ? outlineData.projection ?? null : null, [outlineData]);
  const outline = useMemo(() => outlinePoints(outlineData), [outlineData]);
  const outlineBounds = useMemo(() => gameId === "iracing" ? ribbonBounds(outlineData) : null, [outlineData, gameId]);
  const { data: sectorsData } = useTrackSectors(selectedTrack ?? undefined);
  const knownSegments = useMemo((): SpectateSegment[] | null => {
    const s = sectorsData as { segments?: SpectateSegment[] } | undefined;
    return s?.segments ?? null;
  }, [sectorsData]);
  const syntheticOutline = useMemo(() => drivenOutline(comparison), [comparison]);
  const segmentTimings = useMemo(() => segmentTimes(knownSegments, comparison), [knownSegments, comparison]);
  return { projection, outline, outlineBounds, segments: knownSegments ?? [], syntheticOutline, segmentTimings };
}

export type CompareTrackShape = ReturnType<typeof useCompareTrackShape>;
