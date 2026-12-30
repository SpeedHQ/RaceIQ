import { ams2IdentityId } from "./identity";
import type { GameAdapter } from "@raceiq/shared/games/types";
import { ams2CarCatalog, ams2TrackCatalog, findAMS2CatalogTrack, findAMS2TrackByTelemetryName, setAMS2CatalogRows } from "./catalog";
export { ams2CarCatalog, ams2TrackCatalog } from "./catalog";
const cars = new Map<string, string>();
const tracks = new Map<string, string>();
const trackLengths = new Map<string, number>();
// Native class names are text. Use a stable RaceIQ identifier for the numeric
// packet field and retain the original name for display and replay.
const ams2CarClassNames: Record<number, string> = {};

function addCatalogIdentities(): void {
  for (const car of ams2CarCatalog) {
    cars.set(car.id, car.name);
    for (const name of car.classes) ams2CarClassNames[Number(ams2IdentityId(name))] = name;
  }
  for (const track of ams2TrackCatalog) {
    if (track.telemetryName !== null) tracks.set(track.id, track.telemetryName);
    if (track.nativeLengthM !== null) trackLengths.set(track.id, track.nativeLengthM);
  }
}
addCatalogIdentities();

/** Uses the cars and tracks the server answered with instead of the built-in ones. */
export function setAMS2Catalog(...rows: Parameters<typeof setAMS2CatalogRows>): void {
  setAMS2CatalogRows(...rows);
  addCatalogIdentities();
}
export function getAMS2CatalogTrack(id: string) {
  // Observed telemetry owns its legacy ID, even if a server catalog ID collides.
  return tracks.has(id) ? findAMS2TrackByTelemetryName(tracks.get(id)!) : findAMS2CatalogTrack(id);
}
export function getAMS2DiscoveredCarName(id: string): string | undefined { return cars.get(id); }
export function hasAMS2CarIdentity(id: string): boolean { return cars.has(id); }
export function hasAMS2TrackIdentity(id: string): boolean { return findAMS2CatalogTrack(id) !== undefined || tracks.has(id); }
export function getAMS2TrackLength(ordinal: number | string): number | undefined { return trackLengths.get(String(ordinal)); }
export function getAMS2DiscoveredTrackName(ordinal: number | string): string | undefined { return tracks.get(String(ordinal)); }
export function getAMS2DisplayTrackName(id: string): string { return getAMS2CatalogTrack(id)?.name ?? tracks.get(id) ?? `AMS2 track #${id}`; }
export function getAMS2SharedTrackName(id: string): string | undefined { return getAMS2CatalogTrack(id)?.commonTrackName ?? undefined; }
export function registerAMS2Identity(car: number | string, carName: string, track: number | string, trackName: string, trackLengthM?: number): void {
  cars.set(String(car), carName); tracks.set(String(track), trackName);
  if (trackLengthM != null && Number.isFinite(trackLengthM) && trackLengthM > 0) trackLengths.set(String(track), trackLengthM);
}
export function injectDiscoveredAMS2Identity(carRows: Iterable<{ ordinal?: number | string; carId?: string; trackId?: string; name: string }>, trackRows: Iterable<{ ordinal?: number | string; carId?: string; trackId?: string; name: string }>): void {
  for (const car of carRows) cars.set(String(car.carId ?? car.ordinal), car.name);
  for (const track of trackRows) tracks.set(String(track.trackId ?? track.ordinal), track.name);
}
export function registerAMS2CarClass(name: string): number {
  if (!name) return 0;
  const id = Number(ams2IdentityId(name));
  if (ams2CarClassNames[id] && ams2CarClassNames[id] !== name) return 0;
  ams2CarClassNames[id] = name;
  return id;
}
const unavailable = { source: "unavailable", reason: "source-limitation" } as const;
export const ams2Adapter: GameAdapter = {
  id: "ams2", displayName: "Automobilista 2", shortName: "AMS2", routePrefix: "ams2",
  carClassNames: ams2CarClassNames,
  coordSystem: "ams2-world", nativeSectors: false, appendsDelayedFinishFrame: false,
  // The sector being driven keeps counting, so only splits before the running one are complete.
  getNativeSectorSplits: packet => {
    const times = packet.ams2?.currentSectorTimes;
    if (!times) return undefined;
    const running = times.findLastIndex(time => time > 0);
    const elapsed = times.reduce((sum, time) => time > 0 ? sum + time : sum, 0);
    if (Math.abs(elapsed - packet.CurrentLap) > 0.05) return undefined;
    return times.map((time, index) => index < running && time > 0 ? time : undefined);
  },
  authoritativeTrackLength: true, steeringCenter: 0, steeringRange: 127,
  carForwardOffset: yaw => [Math.sin(yaw), Math.cos(yaw)],
  followViewRotation: yaw => Math.PI - yaw,
  telemetry: {
    fuel: { packetUnit: "litre", binding: {kind: "value", semanticId: "fuel.fuel"} },
    tireTemperature: {packetUnit: "celsius", binding: {kind: "value", semanticId: "tire.temperature.surface.representative"}},
    brakeTemperature: {packetUnit: "celsius", binding: {kind: "value", semanticId: "brakes.brake-temp"}},
    tirePressure: {packetUnit: "psi", binding: {kind: "value", semanticId: "tires.tire-pressure"}},
    clutch: {source: "direct", freshness: "continuous", binding: {kind: "value", semanticId: "inputs.clutch"}},
    pitStatus: {source: "direct", freshness: "continuous", binding: {kind: "value", semanticId: "race.on-pit-road"}},
    analysis: {balance: unavailable, gripDemand: unavailable, traction: unavailable,
      surface: unavailable, slipRatio: unavailable, slipAngle: unavailable, lateralSlip: unavailable,
      suspensionCompressionBias: unavailable,
      suspensionTravel: {source: "direct", freshness: "continuous", display: "millimeters", binding: {kind: "value", semanticId: "suspension.suspension-travel-m"}},
      wheelRotation: {source: "direct", freshness: "continuous", display: "per-wheel", binding: {kind: "value", semanticId: "tires.wheel-rotation-speed"}},
      tireTemperature: {source: "direct", freshness: "continuous", display: "per-wheel", binding: {kind: "value", semanticId: "tire.temperature.surface.representative"}},
      tirePressure: {source: "direct", freshness: "continuous", display: "per-wheel", binding: {kind: "value", semanticId: "tires.tire-pressure"}},
      tireHealth: {source: "direct", freshness: "continuous", display: "per-wheel", binding: {kind: "value", semanticId: "tires.tire-wear"}},
    },
  },
  tireHealthThresholds: {green: .85, yellow: .7}, tireTempThresholds: {cold: 70, warm: 105, hot: 125},
  suspensionThresholds: {values: [25,65,85]},
  suspensionTravelRangeMm: { min: 0, max: 200, extensionPositive: true },
  getCarName: id => cars.get(id) ?? `AMS2 car #${id}`,
  getTrackName: getAMS2DisplayTrackName,
  getSharedTrackName: getAMS2SharedTrackName,
  getTrackIdByName: name => [...tracks].find(([id,n]) => n.toLowerCase() === name.toLowerCase() || getAMS2DisplayTrackName(id).toLowerCase() === name.toLowerCase())?.[0]
    ?? ams2TrackCatalog.find(track => track.name.toLowerCase() === name.toLowerCase() || track.layout.toLowerCase() === name.toLowerCase())?.id,
};
