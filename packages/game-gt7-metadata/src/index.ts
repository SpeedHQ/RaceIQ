import type { GameAdapter } from "@raceiq/shared/games/types";
import { cars as carsFile } from "#catalog-data";
import { gt7TrackName, setGT7TrackNames } from "./tracks";

const unavailable = { source: "unavailable", reason: "source-limitation" } as const;
const carNameById = new Map(carsFile.cars.map((car) => [car.id, car.name]));

export function gt7Cars(): { id: string; name: string }[] {
  return Array.from(carNameById, ([id, name]) => ({ id, name }));
}

/** Uses the names the server answered with instead of the built-in ones. */
export function setGT7Catalog(cars: readonly { id: string; name: string }[], tracks: readonly { id: string; name: string }[]): void {
  for (const car of cars) carNameById.set(car.id, car.name);
  setGT7TrackNames(tracks);
}

export const gt7Adapter: GameAdapter = {
  id: "gt7",
  displayName: "Gran Turismo 7",
  shortName: "GT7",
  routePrefix: "gt7",
  coordSystem: "gt7-world",
  suspensionTravelRangeMm: { min: 0, max: 100 },
  nativeSectors: false,
  appendsDelayedFinishFrame: false,
  authoritativeTrackLength: false,
  steeringCenter: 0,
  steeringRange: 127,
  followViewRotation: yaw => Math.PI - yaw,
  telemetry: {
    fuel: { packetUnit: "litre", binding: { kind: "value", semanticId: "fuel.fuel" } },
    tireTemperature: { packetUnit: "celsius", binding: { kind: "value", semanticId: "tire.temperature.surface.representative" } },
    handBrake: { source: "direct", freshness: "continuous", binding: { kind: "value", semanticId: "brakes.hand-brake" } },
    analysis: {
      balance: unavailable,
      gripDemand: unavailable,
      traction: unavailable,
      surface: unavailable,
      slipAngle: unavailable,
      lateralSlip: unavailable,
      tirePressure: unavailable,
      tireWearRate: unavailable,
      suspensionCompressionBias: unavailable,
      gForce: unavailable,
      slipRatio: unavailable,
      wheelRotation: { source: "direct", freshness: "continuous", display: "per-wheel", binding: { kind: "value", semanticId: "tires.wheel-rotation-speed" } },
      tireTemperature: { source: "direct", freshness: "continuous", display: "per-wheel", binding: { kind: "value", semanticId: "tire.temperature.surface.representative" } },
      tireHealth: unavailable,
      suspensionTravel: { source: "direct", freshness: "continuous", display: "millimeters", binding: { kind: "value", semanticId: "suspension.suspension-travel-m" } },
    },
  },
  tireHealthThresholds: { green: 0.85, yellow: 0.7 },
  tireTempThresholds: { cold: 60, warm: 95, hot: 120 },
  suspensionThresholds: { values: [25, 65, 85], millimeterMode: "absolute" },
  getCarName: id => carNameById.get(id) ?? `GT7 car #${id}`,
  getTrackName: id => gt7TrackName(id) ?? `GT7 track #${id}`,
  carForwardOffset: yaw => [Math.sin(yaw), Math.cos(yaw)],
};
