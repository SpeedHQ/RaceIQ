// Query all cars for tune form.
import { useQuery } from "@tanstack/react-query";
import type { TuneFormCar } from "../../../contracts";
import { useRequiredGameId } from "@raceiq/client-platform/stores/game";
import { fetchCars } from "../../rpc";

export function useAllCars() {
  const gameId = useRequiredGameId();
  return useQuery<TuneFormCar[]>({
    queryKey: ["all-cars", gameId],
    queryFn: () => fetchCars(gameId),
    staleTime: Infinity,
  });
}
