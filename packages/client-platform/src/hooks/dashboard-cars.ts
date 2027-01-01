import type { GameId } from "@raceiq/shared/games/ids";
import { useQuery } from "@tanstack/react-query";
import { F1_STAND_IN_IMAGE, f1CarImage } from "@raceiq/frontend-pure/f1-teams";
import { client } from "../rpc/platform-client";
import { rpcJson } from "../rpc/rpc-json";

interface DashboardCar {
  id?: string | null;
  class?: string;
  imageUrl?: string | null;
  /** A studio shot on an opaque backdrop, cropped to the car band rather than fitted whole. */
  studioImage?: boolean;
  specs?: { imageUrl?: string | null; pi?: number } | null;
}

/** Crop a studio shot to its car band and fade its backdrop's edges into the card. */
export const STUDIO_CAR_IMAGE_CLASS = "object-cover object-[50%_52%] [mask-image:linear-gradient(to_right,transparent,black_35%),linear-gradient(to_bottom,black_75%,transparent)] [mask-composite:intersect]";

/** The catalog car a dashboard card shows, matched by the recorded car id. */
export function useDashboardCar(gameId: GameId | null | undefined, carId: string | null | undefined, enabled: boolean): DashboardCar | undefined {
  const { data: cars } = useDashboardCars(gameId, enabled && gameId !== "ac-evo");
  // AC Evo records the game's car name, whose punctuation can differ from the catalog's; the server resolves it.
  const { data: acEvoCar } = useQuery<DashboardCar | null>({
    queryKey: ["dashboard-car", "ac-evo", carId],
    queryFn: async () => {
      const car = await rpcJson<{ id: string; class: string; imageModel: string | null } | null>(
        await client.api["ac-evo"].cars[":carId"].$get({ param: { carId: carId! } }),
      );
      return car && { id: car.id, class: car.class, imageUrl: car.imageModel ? `/game-images/ac-evo/cars/ac-evo-${car.imageModel}.png` : null, studioImage: true };
    },
    enabled: gameId === "ac-evo" && !!carId && enabled,
    staleTime: Infinity,
  });
  if (gameId === "ac-evo") return acEvoCar ?? undefined;
  return cars?.find((car) => car.id === carId);
}

function useDashboardCars(gameId: GameId | null | undefined, enabled: boolean) {
  return useQuery<DashboardCar[]>({
    queryKey: ["dashboard-cars", gameId],
    queryFn: async () => {
      if (!gameId || gameId === "ac-evo") return [];
      if (gameId === "acc") {
        const cars = await rpcJson<{ id: number; class: string }[]>(await client.api.acc.cars.$get());
        return cars.map((car) => ({ id: String(car.id), class: car.class, imageUrl: `/game-images/acc/cars/acc-${car.id}.jpg` }));
      }
      const cars = await rpcJson<DashboardCar[]>(await client.api.cars.$get({}, { headers: { "X-Game-Id": gameId } }));
      if (gameId === "f1-2025") {
        return cars.map((car) => ({
          ...car,
          imageUrl: f1CarImage(car.id) ?? F1_STAND_IN_IMAGE,
        }));
      }
      return gameId === "iracing" ? cars.map((car) => ({ ...car, studioImage: true })) : cars;
    },
    enabled: !!gameId && enabled,
    staleTime: Infinity,
  });
}
