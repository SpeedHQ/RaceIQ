import { loadBundledPointCsv } from "../resolve-name";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";

/** Bundled centerline for games addressing tracks by numeric ordinal. */
export function getOrdinalOutline(trackId: string, gameId: string): Point[] | null {
  const ordinal = Number(trackId);
  if (!trackId || !Number.isInteger(ordinal)) return null;
  return loadBundledPointCsv(ordinal, gameId, "centerline");
}
