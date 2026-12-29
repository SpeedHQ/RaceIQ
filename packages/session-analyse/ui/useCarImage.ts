import { useDashboardCar } from "@raceiq/client-platform/hooks/dashboard-cars";
import { useCarImageSource } from "@raceiq/client-platform/hooks/game-packs";
import type { GameId } from "@raceiq/shared/games/ids";

export function useCarImage(gameId: GameId | null | undefined, carId: string | null | undefined): ReturnType<typeof useCarImageSource> & { studio?: boolean } {
  const car = useDashboardCar(gameId, carId, Boolean(gameId && carId));
  return { ...useCarImageSource(gameId, car?.imageUrl || car?.specs?.imageUrl), studio: car?.studioImage };
}
