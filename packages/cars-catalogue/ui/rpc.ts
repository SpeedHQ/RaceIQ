import { createRpcClient } from "@raceiq/client-platform/rpc/client";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import type { GameId } from "@raceiq/shared/games/ids";
import type { AccCatalogueCar, AcEvoCatalogueCar, Car, F1CatalogueCar, IRacingCatalogueCar, LMUCatalogueCar } from "../contracts";
import type { AccCarRoutes, AcEvoCarRoutes, CarRoutes } from "../server";

const client = createRpcClient<CarRoutes>();
const accClient = createRpcClient<AccCarRoutes>();
const acEvoClient = createRpcClient<AcEvoCarRoutes>();

async function loadCatalogue<T>(gameId: GameId): Promise<T[]> {
  return rpcJson<T[]>(await client.api.cars.$get({}, { headers: { "X-Game-Id": gameId } }));
}

export const loadCars = (gameId: GameId) => loadCatalogue<Car>(gameId);
export const loadF1Cars = () => loadCatalogue<F1CatalogueCar>("f1-2025");
export const loadIRacingCars = (gameId: "iracing" | "ams2") => loadCatalogue<IRacingCatalogueCar>(gameId);
export const loadLMUCars = () => loadCatalogue<LMUCatalogueCar>("lmu");

export async function loadAccCars(): Promise<AccCatalogueCar[]> {
  return rpcJson<AccCatalogueCar[]>(await accClient.api.acc.cars.$get());
}

export async function loadAcEvoCars(): Promise<AcEvoCatalogueCar[]> {
  return rpcJson<AcEvoCatalogueCar[]>(await acEvoClient.api["ac-evo"].cars.$get());
}
