import type { TrackGeometryProvider } from "@raceiq/game-sdk/games/types";
import { getRecordedOutlineById } from "@raceiq/game-catalogs/racing/tracks/recording/outlines";
import { getLMUTrack } from "@raceiq/game-lmu-metadata/catalog";
import { getLMUTrackBoundaries, getLMUTrackOutline } from "@raceiq/game-lmu-metadata/track-boundaries";

export const lmuTrackGeometry: TrackGeometryProvider = {
  boundaries: (trackId) => {
    const boundaries = getLMUTrackBoundaries(trackId);
    if (!boundaries) return null;
    return {
      leftEdge: boundaries.leftEdge,
      rightEdge: boundaries.rightEdge,
      centerLine: boundaries.centerLine ?? null,
      pitLane: boundaries.pitLane,
      raceLine: boundaries.raceLine,
    };
  },
  outline: (trackId) => getRecordedOutlineById(trackId, "lmu"),
  raceLine: (trackId) => getLMUTrackBoundaries(trackId)?.raceLine ?? null,
  catalogueFlip: { flipX: true, flipZ: true },
  referenceOutline: (trackId) => getLMUTrackOutline(trackId),
  sectorBoundaries: (trackId) => {
    const track = getLMUTrack(trackId);
    return {
      s1End: track?.sectorFractions?.[0] ?? 1 / 3,
      s2End: track?.sectorFractions?.[1] ?? 2 / 3,
      trackLength: (track?.lengthKm ?? 0) * 1_000,
    };
  },
  sharedSegmentLengthMeters: (trackId) => {
    const track = getLMUTrack(trackId);
    return track ? track.lengthKm * 1_000 : null;
  },
};
