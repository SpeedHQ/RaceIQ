import type { TrackSectors } from "@raceiq/shared/racing/tracks/sectors";
import { loadTrackGeometry } from "@raceiq/shared/racing/tracks/storage/meta";
import { tryGetServerGame } from "../games/registry";

/** Sector boundaries for one game's track: curated for the game, else bundled, else thirds. */
export function resolveTrackSectors(gameId: string | undefined, trackId: string | null | undefined): TrackSectors {
  const slug = gameId && trackId != null ? tryGetServerGame(gameId)?.getSharedTrackName?.(trackId) ?? undefined : undefined;
  const geometry = slug && gameId ? loadTrackGeometry(slug, gameId) : null;
  return geometry?.sectors ?? { s1End: 1 / 3, s2End: 2 / 3 };
}
