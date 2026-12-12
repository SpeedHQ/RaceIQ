import type { TrackGeometryProvider } from "@raceiq/game-sdk/games/types";
import { getOrdinalRaceLine, ordinalFromTrackId } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import { getOrdinalOutline, getRecordedOutlineById } from "@raceiq/game-catalogs/racing/tracks/recording/outlines";
import { getIRacingOfficialOutline } from "@raceiq/game-iracing-metadata/racing/tracks/official-outline";
import { getIRacingSvgTrackMap } from "./track-map";

export const iracingTrackGeometry: TrackGeometryProvider = {
  boundaries: () => null,
  outline: (trackId) => {
    const ordinal = ordinalFromTrackId(trackId);
    return getOrdinalOutline(trackId, "iracing") ?? (ordinal === null ? null : getIRacingOfficialOutline(ordinal));
  },
  raceLine: (trackId) => getOrdinalRaceLine(trackId, "iracing", false),
  map: (trackId) => getIRacingSvgTrackMap(Number(trackId)),
  outlineDetails: (trackId) => {
    const recorded = getRecordedOutlineById(trackId, "iracing");
    return recorded ? { points: recorded, closed: true, source: "generated", recorded: true } : undefined;
  },
  backfillsOutlineFromLaps: true,
};
