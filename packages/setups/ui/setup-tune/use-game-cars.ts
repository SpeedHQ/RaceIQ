import { useQuery } from "@tanstack/react-query";
import type { GameCarOption } from "../../contracts";
import { useSetupsHost } from "../host";

/** ACC and AC Evo selectors use each game's native catalog identity. */
export function useAccCars() {
  const { fetchAccCars } = useSetupsHost();
  return useQuery<GameCarOption[]>({
    queryKey: ["acc-cars-options"],
    queryFn: async () => {
      const rows = await fetchAccCars();
      return rows.map((r) => ({ id: String(r.id), name: r.name, class: r.class }));
    },
    staleTime: Infinity,
  });
}

export function useAcEvoCars() {
  const { fetchAcEvoCars } = useSetupsHost();
  return useQuery<GameCarOption[]>({
    queryKey: ["ac-evo-cars-options"],
    queryFn: () => fetchAcEvoCars(),
    staleTime: Infinity,
  });
}
