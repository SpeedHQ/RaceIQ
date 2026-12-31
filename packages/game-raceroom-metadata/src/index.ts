import type { GameAdapter } from "@raceiq/shared/games/types";
import { catalog } from "#catalog-data";

const carClasses: Record<string, string> = catalog.carClasses;
// Retired official class retained for historical recordings; not an active catalog entry.
const classNames: Record<string, string> = { "4813": "NSU TTS Cup", ...catalog.classes };
type CarDetails = (typeof catalog.carDetails)[keyof typeof catalog.carDetails];
const modelDetails: Record<string, CarDetails> = catalog.carDetails;
export const raceRoomCars = Object.entries(catalog.cars).map(([id, name]) => ({
  id, name, category: classNames[carClasses[id] ?? ""] ?? "",
  ...modelDetails[id]!,
  searchTerms: modelDetails[id]?.manufacturer,
}));
interface TrackDetails { circuitId: string; circuitName: string; variant: string; commonTrackName: string | null; maxVehicles: number }
const layoutDetails: Record<string, TrackDetails> = catalog.trackDetails;
export const raceRoomTracks = Object.entries(catalog.tracks).map(([id, name]) => ({
  id, name, ...layoutDetails[id]!,
}));
const trackMetadata = new Map(raceRoomTracks.map(track => [track.id, track]));
export function getRaceRoomSharedTrackName(id: string): string | undefined {
  return trackMetadata.get(id)?.commonTrackName ?? undefined;
}

const cars = new Map<string, string>(Object.entries(catalog.cars));
const tracks = new Map<string, string>(Object.entries(catalog.tracks));

/** What the web app needs to show names. */
export interface RaceRoomNames {
  cars: { id: string; name: string; classId: string; category: string }[];
  tracks: { id: string; name: string; commonTrackName: string | null }[];
}

export function raceRoomNames(): RaceRoomNames {
  return {
    cars: raceRoomCars.map(({ id, name, category }) => ({ id, name, classId: carClasses[id] ?? "", category })),
    tracks: raceRoomTracks.map(({ id, name, commonTrackName }) => ({ id, name, commonTrackName })),
  };
}

/** Uses the names the server answered with instead of the built-in ones. */
export function setRaceRoomNames(names: RaceRoomNames): void {
  for (const { id, name, classId, category } of names.cars) {
    cars.set(id, name);
    if (classId && category) classNames[classId] = category;
  }
  for (const { id, name, commonTrackName } of names.tracks) {
    tracks.set(id, name);
    const metadata = trackMetadata.get(id);
    if (metadata) metadata.commonTrackName = commonTrackName;
  }
}

const observedTracks = new Map<string, string>();

export function registerRaceRoomTrack(id: string, name: string): void {
  observedTracks.set(id, name);
}

const unavailable = { source: "unavailable", reason: "source-limitation" } as const;
const direct = { source: "direct", freshness: "continuous" } as const;

export const raceRoomAdapter: GameAdapter = {
  id: "raceroom",
  displayName: "RaceRoom Racing Experience",
  shortName: "RaceRoom",
  routePrefix: "raceroom",
  coordSystem: "raceroom-world",
  nativeSectors: true,
  getNativeSectorLayout(packet) {
    const data = packet.raceroom;
    if (!data || data.sectorStarts.length !== 3) return undefined;
    return { starts: data.sectorStarts, lapFraction: data.lapFraction, trackLengthM: data.trackLengthM };
  },
  appendsDelayedFinishFrame: false,
  authoritativeTrackLength: true,
  carForwardOffset: yaw => [Math.sin(yaw), Math.cos(yaw)],
  followViewRotation: yaw => Math.PI - yaw,
  carClassNames: classNames,
  steeringCenter: 0,
  steeringRange: 254,
  getSharedTrackName: getRaceRoomSharedTrackName,
  getCarName: id => cars.get(id) ?? `RaceRoom car #${id}`,
  getTrackName: id => tracks.get(id) ?? observedTracks.get(id) ?? `RaceRoom layout #${id}`,
  getTrackIdByName: name => {
    const normalized = name.toLowerCase();
    return [...tracks].find(([, label]) => label.toLowerCase() === normalized)?.[0]
      ?? [...observedTracks].find(([, label]) => label.toLowerCase() === normalized)?.[0];
  },
  telemetry: {
    fuel: { packetUnit: "litre" },
    tireTemperature: { packetUnit: "celsius" },
    tirePressure: { packetUnit: "psi" },
    brakeTemperature: { packetUnit: "celsius" },
    clutch: { ...direct, binding: { kind: "value", semanticId: "inputs.clutch" } },
    pitStatus: { ...direct, binding: { kind: "value", semanticId: "race.on-pit-road" } },
    analysis: {
      balance: unavailable, gripDemand: unavailable, traction: unavailable,
      surface: unavailable, slipRatio: unavailable, slipAngle: unavailable,
      lateralSlip: unavailable, suspensionCompressionBias: unavailable,
      suspensionTravel: { ...direct, display: "millimeters", binding: { kind: "value", semanticId: "suspension.suspension-travel-m" } },
      tirePressure: { ...direct, display: "per-wheel", binding: { kind: "value", semanticId: "tires.tire-pressure" } },
      tireTemperature: { ...direct, display: "per-wheel", binding: { kind: "value", semanticId: "tire.temperature.surface.representative" } },
      tireHealth: { ...direct, display: "per-wheel", binding: { kind: "value", semanticId: "tires.tire-wear" } },
      wheelRotation: { ...direct, display: "per-wheel", binding: { kind: "value", semanticId: "tires.wheel-rotation-speed" } },
    },
  },
  tireHealthThresholds: { green: 0.85, yellow: 0.7 },
  tireTempThresholds: { cold: 70, warm: 105, hot: 125 },
  suspensionTravelRangeMm: { min: 0, max: 100, extensionPositive: true },
  suspensionThresholds: { values: [25, 65, 85] },
};

export { composeRaceRoomTrackName } from "./track-name";
