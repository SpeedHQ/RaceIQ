import type { TrackGeometryProvider } from "@raceiq/game-sdk/games/types";
import { getOrdinalRaceLine, ordinalFromTrackId, toProviderTrackGeometry } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import { getBundledTrackName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import { getOrdinalOutline } from "@raceiq/game-catalogs/racing/tracks/recording/outlines";
import { loadNativeSvgBoundary } from "@raceiq/shared/racing/tracks/geometry/native-svg";

export const f1TrackGeometry: TrackGeometryProvider = {
  boundaries: (trackId) => {
    const ordinal = ordinalFromTrackId(trackId);
    const name = ordinal === null ? null : getBundledTrackName("f1-2025", ordinal);
    return toProviderTrackGeometry(name ? loadNativeSvgBoundary("f1-2025", name) : null, getOrdinalRaceLine(trackId, "f1-2025", true));
  },
  outline: (trackId) => getOrdinalOutline(trackId, "f1-2025"),
  raceLine: (trackId) => getOrdinalRaceLine(trackId, "f1-2025", true),
};
