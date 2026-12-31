import type { TrackGeometryProvider } from "@raceiq/game-sdk/games/types";
import { getOrdinalRaceLine, ordinalFromTrackId } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import { getOrdinalOutline } from "@raceiq/game-catalogs/racing/tracks/recording/outlines";
import { getIRacingSegmentOffset } from "@raceiq/game-iracing-metadata/racing/tracks/catalogs/iracing";
import { getIRacingOfficialOutline } from "@raceiq/game-iracing-metadata/racing/tracks/official-outline";
import { getIRacingSvgTrackMap } from "./track-map";

export const iracingTrackGeometry: TrackGeometryProvider = {
  boundaries: () => null,
  outline: (trackId) => {
    const ordinal = ordinalFromTrackId(trackId);
    return getOrdinalOutline(trackId, "iracing") ?? (ordinal === null ? null : getIRacingOfficialOutline(ordinal));
  },
  raceLine: (trackId) => getOrdinalRaceLine(trackId, "iracing", false),
  sharedSegmentOffset: (trackId) => getIRacingSegmentOffset(Number(trackId)),
  map: (trackId) => getIRacingSvgTrackMap(Number(trackId)),
};
