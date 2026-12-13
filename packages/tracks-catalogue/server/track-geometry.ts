import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import type { TrackGeometry, TrackGeometryProvider } from "@raceiq/game-sdk/games/types";

function withCenterLine(geometry: TrackGeometry): TrackGeometry {
  if (geometry.centerLine?.length) return geometry;
  const count = Math.min(geometry.leftEdge.length, geometry.rightEdge.length);
  const centerLine = Array.from({ length: count }, (_, index) => ({
    x: (geometry.leftEdge[index].x + geometry.rightEdge[index].x) / 2,
    z: (geometry.leftEdge[index].z + geometry.rightEdge[index].z) / 2,
  }));
  return { ...geometry, centerLine };
}

const withCenterLines = new WeakMap<TrackGeometryProvider, TrackGeometryProvider>();

/** The game's geometry provider with a guaranteed centre line, or null when the game ships none. */
export function getTrackGeometry(gameId: string): TrackGeometryProvider | null {
  const provider = tryGetServerGame(gameId)?.trackGeometry;
  if (!provider) return null;
  let wrapped = withCenterLines.get(provider);
  if (!wrapped) {
    wrapped = {
      ...provider,
      boundaries(trackId, options) {
        const geometry = provider.boundaries(trackId, options);
        return geometry ? withCenterLine(geometry) : null;
      },
    };
    withCenterLines.set(provider, wrapped);
  }
  return wrapped;
}
