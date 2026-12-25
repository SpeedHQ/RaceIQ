import type { InstalledVenue } from "@raceiq/scene-3d/rendering/venue-source";
import { VenueHttpError, type VenueStyle } from "@raceiq/scene-3d/rendering/venue-stream";

export const replaySceneryStyleSetting = "spectate-scenery-style";

export function storedReplaySceneryStyle(): VenueStyle {
  try {
    return localStorage.getItem(replaySceneryStyleSetting) === "wireframe" ? "wireframe" : "textured";
  } catch {
    return "textured";
  }
}

export interface ReplaySceneryPayload extends InstalledVenue {
  base: ArrayBuffer;
}
export type ReplaySceneryFailure = "not-found" | "unavailable" | "error";
export type ReplaySceneryPreload = ReplaySceneryPayload | { failure: ReplaySceneryFailure };

export function replaySceneryFailure(error: unknown): ReplaySceneryFailure {
  const status = error instanceof VenueHttpError ? error.status : undefined;
  return status === 404 ? "not-found" : status === 503 ? "unavailable" : "error";
}
