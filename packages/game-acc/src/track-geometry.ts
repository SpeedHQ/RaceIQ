import type { TrackGeometryProvider } from "@raceiq/game-sdk/games/types";
import { getOrdinalRaceLine, ordinalFromTrackId, toProviderTrackGeometry } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import { getBundledTrackName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import { getOrdinalOutline } from "@raceiq/game-catalogs/racing/tracks/recording/outlines";
import { loadAccSvgBoundaryByName } from "@raceiq/shared/racing/tracks/geometry/acc-svg";

export const accTrackGeometry: TrackGeometryProvider = {
  catalogueFlip: { flipX: true, flipZ: false },
  boundaries: (trackId) => {
    const ordinal = ordinalFromTrackId(trackId);
    const name = ordinal === null ? null : getBundledTrackName("acc", ordinal);
    return toProviderTrackGeometry(name ? loadAccSvgBoundaryByName(name) : null, getOrdinalRaceLine(trackId, "acc", false));
  },
  outline: (trackId) => getOrdinalOutline(trackId, "acc"),
  raceLine: (trackId) => getOrdinalRaceLine(trackId, "acc", false),
};
