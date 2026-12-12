import type { TrackGeometryProvider } from "@raceiq/game-sdk/games/types";
import { getOrdinalRaceLine, ordinalFromTrackId, toProviderTrackGeometry } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import { getRecordedOutlineById } from "@raceiq/game-catalogs/racing/tracks/recording/outlines";
import { getAMS2TrackBoundaries } from "@raceiq/game-ams2-metadata/track-boundaries";

export const ams2TrackGeometry: TrackGeometryProvider = {
  boundaries: (trackId) => {
    const ordinal = ordinalFromTrackId(trackId);
    return toProviderTrackGeometry(ordinal === null ? null : getAMS2TrackBoundaries(ordinal), getOrdinalRaceLine(trackId, "ams2", false));
  },
  outline: (trackId) => {
    if (!trackId) return null;
    const ordinal = ordinalFromTrackId(trackId);
    return getRecordedOutlineById(trackId, "ams2") ?? (ordinal === null ? null : getAMS2TrackBoundaries(ordinal)?.centerLine ?? null);
  },
  raceLine: (trackId) => getOrdinalRaceLine(trackId, "ams2", false),
};
