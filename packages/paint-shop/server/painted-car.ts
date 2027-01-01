import { Effect } from "effect";
import { sceneRequest } from "@raceiq/lap-replay/server/scene-host";
import { readPaintSurface, type PaintSurface } from "../contracts";
import { PaintFailure } from "./failure";
import { sheetOverlap } from "./sheet-overlap";

/** The full-detail model of an installed car; undefined when the game or the car is missing. */
export type CarGlbLoader = (carId: string) => Promise<Uint8Array | undefined>;

export interface PaintedCar {
  surface: PaintSurface;
  /** The livery sheet paints several places with one area. */
  repeatsSheet: boolean;
}

// A full-detail surface takes tens of megabytes, and a driver paints one car at a time.
const MAX_CARS = 2;
const REPEATED_SHARE = 0.05;

/** The scene worker owns the game archive and keeps the decoded model. */
export const loadInstalledCarGlb: CarGlbLoader = async carId => {
  const response = await sceneRequest(`/api/replay/evo-scene/car.glb?detail=full&carId=${encodeURIComponent(carId)}`);
  return response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined;
};

export const carUnavailable = () =>
  new PaintFailure({ code: "car_unavailable", message: "Could not read this car. Check that Assetto Corsa EVO is installed and has the car." });

/** Reads the paintable body of each car once; null marks a car without a paint slot. */
export function createPaintedCars(loadGlb: CarGlbLoader) {
  /** Ordered from least to most recently used. */
  const cars = new Map<string, Promise<PaintedCar | null | undefined>>();

  async function read(carId: string): Promise<PaintedCar | null | undefined> {
    const glb = await loadGlb(carId);
    if (!glb) return undefined;
    const surface = readPaintSurface(glb);
    return surface ? { surface, repeatsSheet: sheetOverlap(surface) >= REPEATED_SHARE } : null;
  }

  async function cached(carId: string): Promise<PaintedCar | null | undefined> {
    const pending = cars.get(carId) ?? read(carId);
    cars.delete(carId);
    cars.set(carId, pending);
    if (cars.size > MAX_CARS) cars.delete(cars.keys().next().value!);
    const forget = () => { if (cars.get(carId) === pending) cars.delete(carId); };
    try {
      const car = await pending;
      if (car === undefined) forget();
      return car;
    } catch (error) {
      forget();
      throw error;
    }
  }

  return (carId: string): Effect.Effect<PaintedCar, PaintFailure> => Effect.gen(function* () {
    const car = yield* Effect.tryPromise({
      try: () => cached(carId),
      catch: cause => {
        console.error(`[PaintShop] Failed to read ${carId}:`, cause);
        return carUnavailable();
      },
    });
    if (car === undefined) return yield* carUnavailable();
    if (car === null) return yield* new PaintFailure({ code: "car_not_paintable", message: "This car has no paintable bodywork." });
    return car;
  });
}
