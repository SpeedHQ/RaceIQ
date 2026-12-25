import { useDashboardCar } from "@raceiq/client-platform/hooks/dashboard-cars";
import type { GameId } from "@raceiq/shared/games/ids";

export function useCarImage(gameId: GameId | null | undefined, carId: string | null | undefined): { url: string; studio?: boolean } | undefined {
  const car = useDashboardCar(gameId, carId, Boolean(gameId && carId));
  const url = car?.imageUrl || car?.specs?.imageUrl;
  return url ? { url, studio: car?.studioImage } : undefined;
}
