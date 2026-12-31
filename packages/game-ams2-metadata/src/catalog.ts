import { cars, tracks } from "#catalog-data";

type AMS2CatalogCar = (typeof cars)[number];
type AMS2CatalogTrack = (typeof tracks)[number];

// Server inventory plus explicit compatibility mappings for recorded identities.
export let ams2CarCatalog: readonly AMS2CatalogCar[] = cars;
export let ams2TrackCatalog: readonly AMS2CatalogTrack[] = tracks;
const tracksById = new Map<string, AMS2CatalogTrack>();
const tracksByLayout = new Map<string, AMS2CatalogTrack>();
const tracksByTelemetryName = new Map<string, AMS2CatalogTrack>();

function indexTracks(): void {
  for (const index of [tracksById, tracksByLayout, tracksByTelemetryName]) index.clear();
  for (const track of ams2TrackCatalog) {
    tracksById.set(track.id, track);
    tracksByLayout.set(track.layout.toLowerCase(), track);
    if (track.telemetryName !== null) tracksByTelemetryName.set(track.telemetryName.toLowerCase(), track);
  }
}
indexTracks();

export function setAMS2CatalogRows(nextCars: readonly AMS2CatalogCar[], nextTracks: readonly AMS2CatalogTrack[]): void {
  ams2CarCatalog = nextCars;
  ams2TrackCatalog = nextTracks;
  indexTracks();
}

// Current stock-cache variations for legacy server catalog rows. Keep recorded IDs unchanged.
const historicalLayoutAliases: Readonly<Record<string, string>> = {
  cascais_gp: "cascais",
  campogrande: "campogrande1",
};
export function findAMS2CatalogTrack(id: string): AMS2CatalogTrack | undefined { return tracksById.get(id); }
export function findAMS2TrackByTelemetryName(name: string): AMS2CatalogTrack | undefined {
  const key=name.trim().toLowerCase();
  const exact=tracksByTelemetryName.get(key);
  if(exact) return exact;
  // Match only the exact, globally unique source layout, never a fuzzy display name.
  const variation=name.split(" - ");
  const layout = (variation.length === 2 ? variation[1] : variation.length === 1 ? variation[0] : "").trim().toLowerCase();
  const alias = Object.hasOwn(historicalLayoutAliases, layout) ? historicalLayoutAliases[layout] : undefined;
  return variation.length === 2 || alias ? tracksByLayout.get(alias ?? layout) : undefined;
}
