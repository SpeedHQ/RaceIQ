import type { ReactNode } from "react";
import { CarsCatalogueProvider } from "@raceiq/cars-catalogue/ui";
import type { AccCatalogueCar, AcEvoCatalogueCar, Car, CarsCatalogueHost, F1CatalogueCar, IRacingCatalogueCar, LMUCatalogueCar } from "@raceiq/cars-catalogue/contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import { client } from "../lib/rpc";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";

async function loadCatalog<T>(gameId: GameId): Promise<T[]> {
  return rpcJson<T[]>(await client.api.cars.$get({}, { headers: { "X-Game-Id": gameId } }));
}

const host: CarsCatalogueHost = {
  loadCars: (gameId) => loadCatalog<Car>(gameId),
  loadF1Cars: () => loadCatalog<F1CatalogueCar>("f1-2025"),
  loadAccCars: async () => rpcJson<AccCatalogueCar[]>(await client.api.acc.cars.$get()),
  loadAcEvoCars: async () => rpcJson<AcEvoCatalogueCar[]>(await client.api["ac-evo"].cars.$get()),
  loadIRacingCars: (gameId) => loadCatalog<IRacingCatalogueCar>(gameId),
  loadLMUCars: () => loadCatalog<LMUCatalogueCar>("lmu"),
};

export function CarsCatalogueHostProvider({ children }: { children: ReactNode }) {
  return <CarsCatalogueProvider value={host}>{children}</CarsCatalogueProvider>;
}
