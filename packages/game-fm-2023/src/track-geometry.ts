import type { TrackGeometryProvider } from "@raceiq/game-sdk/games/types";
import { getOrdinalRaceLine, ordinalFromTrackId, toProviderTrackGeometry } from "@raceiq/game-catalogs/racing/tracks/geometry/extracted";
import { getBundledTrackName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import { getOrdinalOutline } from "@raceiq/game-catalogs/racing/tracks/recording/outlines";
import { loadNativeSvgAltitude, loadNativeSvgBoundary } from "@raceiq/shared/racing/tracks/geometry/native-svg";

function layoutName(trackId: string): string | null {
  const ordinal = ordinalFromTrackId(trackId);
  return ordinal === null ? null : getBundledTrackName("fm-2023", ordinal) ?? null;
}

export const forzaTrackGeometry: TrackGeometryProvider = {
  boundaries: (trackId) => {
    const name = layoutName(trackId);
    return toProviderTrackGeometry(name ? loadNativeSvgBoundary("fm-2023", name) : null, getOrdinalRaceLine(trackId, "fm-2023", true));
  },
  outline: (trackId) => getOrdinalOutline(trackId, "fm-2023"),
  raceLine: (trackId) => getOrdinalRaceLine(trackId, "fm-2023", true),
  altitude: (trackId) => {
    const name = layoutName(trackId);
    return name ? loadNativeSvgAltitude("fm-2023", name) : null;
  },
};
