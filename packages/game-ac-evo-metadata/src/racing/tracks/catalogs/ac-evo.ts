import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gameCatalogDir } from "@raceiq/shared/platform/runtime/data-paths";
import {
  normalizeKunosCatalogName,
  parseKunosTrackCatalog,
  type KunosTrack,
} from "@raceiq/shared/racing/tracks/catalogs/kunos";
import { acEvoTrackId, parseAcEvoTrackId } from "../../../identity";

export interface AcEvoTrack extends Omit<KunosTrack, "id"> {
  id: string;
}

export interface AcEvoFreeRoamMap {
  id: string;
  /** URL-safe map key, the game's venue folder (`eifel`). */
  key: string;
  name: string;
  variant: string;
  /** Road-network SVG under the game's asset root. */
  mapSvg: string;
  /** Time Attack routes JSON under the game's asset root. */
  timeAttacks: string;
  /** Sprint race routes JSON under the game's asset root. */
  sprintRaces: string;
}

/** Free-roam worlds: drivable maps without a circuit layout. Only Time Attack runs are recorded. */
export const AC_EVO_FREE_ROAM_MAPS: readonly AcEvoFreeRoamMap[] = [
  {
    id: acEvoTrackId("Eifel", "Freeroam"), key: "eifel", name: "Eifel", variant: "Freeroam",
    mapSvg: "free-roam/eifel.map.svg", timeAttacks: "free-roam/eifel.time-attacks.json", sprintRaces: "free-roam/eifel.sprint-races.json",
  },
];

let tracks: Map<number, KunosTrack> | undefined;
const discoveredTracksById = new Map<string, AcEvoTrack>();
const discoveredTracksBySource = new Map<string, AcEvoTrack>();

function getTracks(): Map<number, KunosTrack> {
  tracks ??= parseKunosTrackCatalog(readFileSync(resolve(gameCatalogDir("ac-evo"), "tracks.csv"), "utf-8"));
  return tracks;
}

/** Legacy ordinal-keyed catalog rows. */
export function getAcEvoLegacyOrdinalTracks(): Map<number, KunosTrack> {
  return getTracks();
}

function curatedTrackName(name: string): string {
  const trimmed = name.trim();
  return trimmed === "Circuit de Spa Francorchamps" ? "Spa-Francorchamps" : trimmed;
}

export function injectDiscoveredAcEvoTracks(rows: {
  id: string;
  name: string;
  trackName?: string | null;
  trackConfiguration?: string | null;
}[]): void {
  for (const row of rows) {
    const sourceName = row.trackName ?? row.name;
    const configuration = row.trackConfiguration ?? "";
    const track: AcEvoTrack = {
      id: row.id,
      name: sourceName,
      variant: configuration,
      commonTrackName: sourceName,
      setupFolder: "",
    };
    for (const curated of getTracks().values()) {
      if (curated.name.trim() !== curatedTrackName(sourceName) || curated.variant.trim() !== configuration.trim()) continue;
      track.commonTrackName = curated.commonTrackName;
      track.setupFolder = curated.setupFolder;
      break;
    }
    discoveredTracksById.set(row.id, track);
    if (row.trackName === null || row.trackConfiguration === null) continue;
    discoveredTracksBySource.set(acEvoTrackId(sourceName, configuration), track);
  }
}

function asNativeTrack(track: KunosTrack): AcEvoTrack {
  return { ...track, id: acEvoTrackId(track.name, track.variant) };
}

export function getAcEvoTrackName(id: string): string {
  const track = getAcEvoTrackById(id) ?? AC_EVO_FREE_ROAM_MAPS.find((map) => map.id === id);
  if (!track) return id;
  return `${track.name} - ${track.variant}`;
}

export function getAcEvoSharedTrackName(id: string): string | undefined {
  return getAcEvoTrackById(id)?.commonTrackName;
}

export function getAcEvoTrackById(id: string): AcEvoTrack | undefined {
  const discovered = discoveredTracksById.get(id);
  if (discovered) return discovered;
  const parsed = parseAcEvoTrackId(id);
  return parsed ? getAcEvoTrackByName(parsed.trackName, parsed.trackConfiguration) : undefined;
}
export function getAcEvoTracks(): Map<string, AcEvoTrack> {
  const merged = new Map<string, AcEvoTrack>();
  for (const track of getTracks().values()) {
    const nativeTrack = asNativeTrack(track);
    merged.set(nativeTrack.id, nativeTrack);
  }
  for (const [id, track] of discoveredTracksById) merged.set(id, track);
  return merged;
}

export function getAcEvoSetupFolderKeys(): string[] {
  const keys = new Set<string>();
  for (const track of getTracks().values()) if (track.setupFolder) keys.add(track.setupFolder);
  for (const track of discoveredTracksById.values()) keys.add(track.name);
  return Array.from(keys).sort();
}

export function getAcEvoSetupFolderAliases(key: string): string[] {
  const needle = normalizeKunosCatalogName(key);
  let baseName: string | undefined;
  for (const track of getTracks().values()) {
    if (track.setupFolder && normalizeKunosCatalogName(track.setupFolder) === needle) {
      baseName = normalizeKunosCatalogName(track.name);
      break;
    }
  }
  if (!baseName) return [key];
  const aliases = new Set<string>([key]);
  for (const track of getTracks().values()) {
    if (track.setupFolder && normalizeKunosCatalogName(track.name) === baseName) aliases.add(track.setupFolder);
  }
  return Array.from(aliases).sort();
}

const setupFolderKey = (folder: string): string => normalizeKunosCatalogName(curatedTrackName(folder));

/** The Setups folder the game saves into for a layout; layouts of one circuit share it. */
export function getAcEvoSetupFolder(trackId: string, existingFolders: readonly string[] = []): string | undefined {
  const track = getAcEvoTrackById(trackId);
  if (!track) return undefined;
  const find = (name: string) => existingFolders.find((folder) => setupFolderKey(folder) === setupFolderKey(name));
  return find(track.name) ?? (track.setupFolder ? find(track.setupFolder) : undefined) ?? track.name.trim();
}

export function matchAcEvoSetupFolder(folder: string, trackId: string): "exact" | "shared-folder" | "other-track" {
  const key = setupFolderKey(folder);
  const layouts = [...getAcEvoTracks().values()].filter((track) =>
    setupFolderKey(track.name) === key || (!!track.setupFolder && setupFolderKey(track.setupFolder) === key));
  if (!layouts.some((track) => track.id === trackId)) return "other-track";
  return new Set(layouts.map((track) => track.variant.trim())).size > 1 ? "shared-folder" : "exact";
}

export function getAcEvoTrackByName(trackName: string, config = ""): AcEvoTrack | undefined {
  const key = acEvoTrackId(trackName, config);
  const discovered = discoveredTracksBySource.get(key);
  if (discovered) return discovered;
  const exact = [...getTracks().values()].filter((track) =>
    track.name.trim() === curatedTrackName(trackName) && track.variant.trim() === config.trim());
  return exact.length === 1 ? asNativeTrack({ ...exact[0]!, name: trackName }) : undefined;
}

export function getAcEvoTrackBySetupFolder(key: string): AcEvoTrack | undefined {
  const needle = normalizeKunosCatalogName(key);
  const discovered = [...discoveredTracksById.values()].filter((track) =>
    normalizeKunosCatalogName(track.name) === needle);
  if (discovered.length > 1) return undefined;
  if (discovered.length === 1) return discovered[0];
  for (const track of getTracks().values()) {
    if (track.setupFolder && normalizeKunosCatalogName(track.setupFolder) === needle) return asNativeTrack(track);
  }
  return undefined;
}

export function getAcEvoTrackByLegacyName(trackName: string): AcEvoTrack | undefined {
  const needle = trackName.trim().normalize("NFC").toLowerCase();
  const tracks = [...getTracks().values()];
  // A venue name spans every layout; its shared slug names exactly one.
  const bySlug = tracks.filter((track) => track.commonTrackName.trim().normalize("NFC").toLowerCase() === needle);
  const matches = bySlug.length ? bySlug : tracks.filter((track) => track.name.trim().normalize("NFC").toLowerCase() === needle);
  return matches.length === 1 ? asNativeTrack(matches[0]!) : undefined;
}


