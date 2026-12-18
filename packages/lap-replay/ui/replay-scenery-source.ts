import { loadVenue, VenueHttpError, type Venue, type VenueStyle } from "@raceiq/scene-3d/rendering/venue-stream";
import type { SpectateSceneFetch } from "./spectate-scene-worker-protocol";

/** Scene API prefix per game with an installed track scene. A game joins the 3D venue stream by adding its entry. */
export const sceneApis = { "ac-evo": "/api/replay/evo-scene", "f1-2025": "/api/replay/f1-scene", "fm-2023": "/api/replay/fm-scene" } as const;
export const replayScenerySetting = "spectate-scenery";
export const replaySceneryStyleSetting = "spectate-scenery-style";

export function storedReplaySceneryStyle(): VenueStyle {
  try {
    return localStorage.getItem(replaySceneryStyleSetting) === "wireframe" ? "wireframe" : "textured";
  } catch {
    return "textured";
  }
}

export interface ReplayScenerySource {
  path: string;
  resourcePrefix: string;
}

export function replayScenerySource(gameId: string | null | undefined, trackId: string | null | undefined): ReplayScenerySource | undefined {
  if (!gameId || !Object.hasOwn(sceneApis, gameId) || !trackId?.trim()) return;
  const api = sceneApis[gameId as keyof typeof sceneApis];
  return { path: `${api}/venue?trackId=${encodeURIComponent(trackId)}`, resourcePrefix: `${api}/resources/` };
}

export interface ReplaySceneryVenue {
  venue: Venue;
  resourceBase: string;
}

export async function loadReplaySceneryVenue({ path, resourcePrefix }: ReplayScenerySource, signal: AbortSignal, request: SpectateSceneFetch): Promise<ReplaySceneryVenue> {
  const venue = await loadVenue(path, signal, request);
  const { resourceBase } = venue;
  if (!resourceBase?.startsWith(resourcePrefix) || !/^[A-Za-z0-9_-]+$/.test(resourceBase.slice(resourcePrefix.length))) {
    throw new Error("Invalid track scene resource base");
  }
  return { venue, resourceBase };
}

export interface ReplaySceneryPayload extends ReplaySceneryVenue {
  base: ArrayBuffer;
}
export type ReplaySceneryFailure = "not-found" | "unavailable" | "error";
export type ReplaySceneryPreload = ReplaySceneryPayload | { failure: ReplaySceneryFailure };

export function replaySceneryFailure(error: unknown): ReplaySceneryFailure {
  const status = error instanceof VenueHttpError ? error.status : undefined;
  return status === 404 ? "not-found" : status === 503 ? "unavailable" : "error";
}
