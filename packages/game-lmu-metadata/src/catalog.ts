import { cars as bundledCars, tracks as bundledTracks } from "#catalog-data";
import { lmuCommonTrackName } from "./common-track-name";

interface LMUCarVariant {
  id: string;
  name: string;
}

export interface LMUCarCatalogEntry {
  id: string;
  name: string;
  class: string;
  series: string[];
  manufacturer: string;
  engine: string;
  thumbnail: string | null;
  variants: LMUCarVariant[];
  vehicleNames: string[];
}

export interface LMUTrackCatalogEntry {
  id: string;
  layout: string;
  name: string;
  venue: string;
  event: string;
  location: string;
  countryCode: string;
  lengthKm: number;
  sectorFractions?: readonly number[];
  boundariesSvg: string;
  commonTrackName?: string;
}

export let lmuCarCatalog: readonly LMUCarCatalogEntry[] = [];
export let lmuTrackCatalog: readonly LMUTrackCatalogEntry[] = [];

const carsById = new Map<string, LMUCarCatalogEntry>();
const tracksById = new Map<string, LMUTrackCatalogEntry>();

function key(value: string): string {
  return value.trim().toLocaleLowerCase();
}

function addAlias<T>(index: Map<string, Set<T>>, alias: string | undefined, value: T): void {
  if (!alias) return;
  const normalized = key(alias);
  if (!normalized) return;

  const values = index.get(normalized) ?? new Set<T>();
  values.add(value);
  index.set(normalized, values);
}
function addCarNameAliases(index: Map<string, Set<LMUCarCatalogEntry>>, name: string, car: LMUCarCatalogEntry): void {
  addAlias(index, name, car);
  addAlias(index, name.replace(/\s+\d{4}$/, ""), car);
}

/** LMU suffixes livery names with the entry's event (`#10:WEC`, `#10:LM`); the catalog lists only some events. */
function withoutEventSuffix(vehicleName: string): string {
  return vehicleName.replace(/:[^:#]*$/, "");
}
function resolveTier<T>(index: Map<string, Set<T>>, values: readonly string[]): T | null | undefined {
  const candidates = new Set<T>();
  let matched = false;
  for (const value of values) {
    const matches = index.get(key(value));
    if (!matches) continue;
    matched = true;
    for (const match of matches) candidates.add(match);
  }
  if (!matched) return undefined;
  return candidates.size === 1 ? candidates.values().next().value : null;
}

const carsByExactId = new Map<string, Set<LMUCarCatalogEntry>>();
const carsByVehicleAlias = new Map<string, Set<LMUCarCatalogEntry>>();
const carsByModelAlias = new Map<string, Set<LMUCarCatalogEntry>>();
const carsByLiveryAlias = new Map<string, Set<LMUCarCatalogEntry>>();
const tracksByExactId = new Map<string, Set<LMUTrackCatalogEntry>>();
const tracksByDisplayName = new Map<string, Set<LMUTrackCatalogEntry>>();

function resolveTrackCandidates(
  index: Map<string, Set<LMUTrackCatalogEntry>>,
  trackIds: readonly string[],
): Set<LMUTrackCatalogEntry> | undefined {
  const populated = trackIds
    .map((trackId) => index.get(key(trackId)))
    .filter((matches): matches is Set<LMUTrackCatalogEntry> => matches !== undefined);
  if (populated.length === 0) return undefined;
  const candidates = new Set(populated[0]);
  for (const matches of populated.slice(1)) {
    for (const candidate of candidates) {
      if (!matches.has(candidate)) candidates.delete(candidate);
    }
  }
  return candidates;
}

function resolveTrackTier(
  index: Map<string, Set<LMUTrackCatalogEntry>>,
  trackIds: readonly string[],
): LMUTrackCatalogEntry | null | undefined {
  const candidates = resolveTrackCandidates(index, trackIds);
  if (candidates === undefined) return undefined;
  return candidates.size === 1 ? candidates.values().next().value : null;
}

// Display names shared only by a circuit's equivalent layouts (Spa ELMS/WEC) resolve to the WEC layout.
function resolveEquivalentDisplayTrack(trackIds: readonly string[]): LMUTrackCatalogEntry | undefined {
  const candidates = resolveTrackCandidates(tracksByDisplayName, trackIds);
  if (!candidates || candidates.size === 0) return undefined;
  const list = [...candidates];
  const first = list[0]!;
  const circuit = first.commonTrackName;
  if (circuit === undefined || !list.every((candidate) => candidate.commonTrackName === circuit)) return undefined;
  return list.find((candidate) => /wec$/i.test(candidate.id)) ?? first;
}

export function getLMUCar(id: string): LMUCarCatalogEntry | undefined {
  return carsById.get(id);
}

export function getLMUTrack(id: string): LMUTrackCatalogEntry | undefined {
  return tracksById.get(id);
}

export function resolveLMUCar(
  carId: string,
  vehicleName?: string,
): LMUCarCatalogEntry | undefined {
  const values = vehicleName === undefined ? [carId] : [carId, vehicleName];
  for (const index of [carsByExactId, carsByVehicleAlias]) {
    const resolved = resolveTier(index, values);
    if (resolved !== undefined) return resolved ?? undefined;
  }
  // Event-agnostic livery match is a fallback; an ambiguous one defers to the model name.
  const livery = resolveTier(carsByLiveryAlias, values.map(withoutEventSuffix));
  if (livery) return livery;
  return resolveTier(carsByModelAlias, values) ?? undefined;
}

let lastTrackLookup: { readonly trackIds: readonly string[]; readonly track: LMUTrackCatalogEntry | undefined } | undefined;

/** Every telemetry frame names its track, so consecutive lookups are nearly always the same. */
export function resolveLMUTrack(
  ...trackIds: string[]
): LMUTrackCatalogEntry | undefined {
  const last = lastTrackLookup;
  if (last && last.trackIds.length === trackIds.length && last.trackIds.every((trackId, index) => trackId === trackIds[index])) return last.track;
  const track = findLMUTrack(trackIds);
  lastTrackLookup = { trackIds, track };
  return track;
}

function findLMUTrack(trackIds: readonly string[]): LMUTrackCatalogEntry | undefined {
  const exact = resolveTrackTier(tracksByExactId, trackIds);
  if (exact !== undefined) return exact ?? undefined;
  const display = resolveTrackTier(tracksByDisplayName, trackIds);
  if (display) return display;
  return resolveEquivalentDisplayTrack(trackIds);
}
const tracksByAssetName = new Map<string, LMUTrackCatalogEntry>();

export function getLMUTrackByAssetName(assetName: string): LMUTrackCatalogEntry | undefined {
  return tracksByAssetName.get(assetName);
}

/** Resolve an unambiguous LMU track identity to shared circuit facts. */
export function getLMUSharedTrackName(name: string): string | undefined {
  return resolveLMUTrack(name)?.commonTrackName;
}

/** Replaces every car and track, for example with the ones an installed pack gave the server. */
export function setLMUCatalog(cars: readonly LMUCarCatalogEntry[], tracks: readonly LMUTrackCatalogEntry[]): void {
  lmuCarCatalog = cars;
  lmuTrackCatalog = tracks;
  lastTrackLookup = undefined;
  for (const index of [carsById, carsByExactId, carsByVehicleAlias, carsByModelAlias, carsByLiveryAlias, tracksById, tracksByExactId, tracksByDisplayName, tracksByAssetName]) index.clear();
  for (const car of cars) {
    carsById.set(car.id, car);
    addAlias(carsByExactId, car.id, car);
    addCarNameAliases(carsByModelAlias, car.name, car);
    for (const variant of car.variants) {
      addAlias(carsByExactId, variant.id, car);
      addAlias(carsByVehicleAlias, variant.id.split("/").at(-1), car);
      addAlias(carsByVehicleAlias, variant.name, car);
      addAlias(carsByLiveryAlias, withoutEventSuffix(variant.name), car);
    }
    for (const vehicleName of car.vehicleNames) {
      addAlias(carsByVehicleAlias, vehicleName, car);
      addAlias(carsByLiveryAlias, withoutEventSuffix(vehicleName), car);
    }
  }
  for (const track of tracks) {
    tracksById.set(track.id, track);
    tracksByAssetName.set(track.boundariesSvg.split("/").pop()!, track);
    addAlias(tracksByExactId, track.id, track);
    addAlias(tracksByExactId, track.id.split("/").at(-1), track);
    addAlias(tracksByExactId, track.layout, track);
    addAlias(tracksByDisplayName, track.name, track);
  }
}

setLMUCatalog(bundledCars.cars, bundledTracks.tracks.map((track) => ({
  ...track,
  boundariesSvg: track.trackSvg,
  commonTrackName: lmuCommonTrackName(track.id),
})));
