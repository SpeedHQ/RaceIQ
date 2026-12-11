// Query all cars for tune form.
import { useQuery } from "@tanstack/react-query";
import type { TuneFormCar } from "../../../contracts";
import { useSetupsHost } from "../../host";

export function useAllCars() {
  const { fetchCars, useRequiredGameId } = useSetupsHost();
  const gameId = useRequiredGameId();
  return useQuery<TuneFormCar[]>({
    queryKey: ["all-cars", gameId],
    queryFn: () => fetchCars(gameId),
    staleTime: Infinity,
  });
}
