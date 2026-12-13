import { resolve } from "node:path";
import { gameCatalogDir } from "@raceiq/shared/platform/runtime/data-paths";
import { readDataFile } from "@raceiq/shared/racing/tracks/storage/files";

const tracksPath = resolve(gameCatalogDir("fm-2023"), "tracks.csv");
const ordinalToTrackName = new Map<number, string>();
const ordinalToCommonTrackName = new Map<number, string>();

let _ordinalsBuilt = false;
function ensureOrdinals() {
  if (_ordinalsBuilt) return;
  _ordinalsBuilt = true;
  const raw = readDataFile(tracksPath);
  for (const line of (raw ?? "").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(",");
    const ordinal = parseInt(parts[0], 10);
    const name = parts[1];
    if (Number.isNaN(ordinal) || !name) continue;
    ordinalToTrackName.set(ordinal, name);
    const commonTrackName = parts[6]?.trim();
    if (commonTrackName) ordinalToCommonTrackName.set(ordinal, commonTrackName);
  }
}

export function getTrackNameByOrdinal(ordinal: number): string | undefined {
  ensureOrdinals();
  return ordinalToTrackName.get(ordinal);
}

/** Curated-data slug shared by every layout of a Forza venue (e.g. "silverstone"). */
export function getForzaCommonTrackName(ordinal: number): string | undefined {
  ensureOrdinals();
  return ordinalToCommonTrackName.get(ordinal);
}
