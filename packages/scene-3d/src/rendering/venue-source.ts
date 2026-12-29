import { loadVenue, type Venue, type VenueRequest } from "./venue-stream";

/** Scene API prefix per game with an installed track scene. A game joins the 3D venue stream by adding its entry. */
export const sceneApis = { "ac-evo": "/api/replay/evo-scene", "f1-2025": "/api/replay/f1-scene", "fm-2023": "/api/replay/fm-scene", lmu: "/api/replay/lmu-scene" } as const;

export interface VenueSource {
  path: string;
  resourcePrefix: string;
}

export function venueSource(gameId: string | null | undefined, trackId: string | null | undefined): VenueSource | undefined {
  if (!gameId || !Object.hasOwn(sceneApis, gameId) || !trackId?.trim()) return;
  const api = sceneApis[gameId as keyof typeof sceneApis];
  return { path: `${api}/venue?trackId=${encodeURIComponent(trackId)}`, resourcePrefix: `${api}/resources/` };
}

export interface InstalledVenue {
  venue: Venue;
  resourceBase: string;
}

export async function loadInstalledVenue({ path, resourcePrefix }: VenueSource, signal: AbortSignal, request: VenueRequest): Promise<InstalledVenue> {
  const venue = await loadVenue(path, signal, request);
  const { resourceBase } = venue;
  if (!resourceBase?.startsWith(resourcePrefix) || !/^[A-Za-z0-9_-]+$/.test(resourceBase.slice(resourcePrefix.length))) {
    throw new Error("Invalid track scene resource base");
  }
  return { venue, resourceBase };
}
