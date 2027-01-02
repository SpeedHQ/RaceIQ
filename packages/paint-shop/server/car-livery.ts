import { Effect } from "effect";
import { z } from "zod";
import { sceneRequest } from "@raceiq/lap-replay/server/scene-host";
import { carUnavailable } from "./painted-car";

const CarLiverySchema = z.object({ model: z.string().min(1), slots: z.string().array(), presets: z.string().array() });
/** A car's folder name, its livery batch names and the visual presets that show an external livery. */
export type CarLivery = z.infer<typeof CarLiverySchema>;

/** The livery details of an installed car; undefined when the game or the car is missing. */
export type CarLiveryLoader = (carId: string) => Promise<CarLivery | undefined>;

export const loadInstalledCarLivery: CarLiveryLoader = async carId => {
  const response = await sceneRequest(`/api/replay/evo-scene/livery.json?carId=${encodeURIComponent(carId)}`);
  return response.ok ? CarLiverySchema.parse(await response.json()) : undefined;
};

export const readCarLivery = (load: CarLiveryLoader, carId: string) => Effect.gen(function* () {
  const livery = yield* Effect.tryPromise({
    try: () => load(carId),
    catch: cause => {
      console.error(`[PaintShop] Failed to read the livery slots of ${carId}:`, cause);
      return carUnavailable();
    },
  });
  return livery ?? (yield* carUnavailable());
});
