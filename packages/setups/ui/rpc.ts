import { createRpcClient } from "@raceiq/client-platform/rpc/client";
import { client as platformClient } from "@raceiq/client-platform/rpc/platform-client";
import { errorFromResponse } from "@raceiq/client-platform/rpc/rpc-error";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import type { GameId } from "@raceiq/shared/games/ids";
import type { GameCarOption, TuneFormCar, TuneUsage } from "../contracts";
import type { SetupsRoutes } from "../server";

export const client = createRpcClient<SetupsRoutes>();

export async function fetchCars(gameId: GameId): Promise<TuneFormCar[]> {
  const response = await platformClient.api.cars.$get({}, { headers: { "X-Game-Id": gameId } });
  if (!response.ok) throw await errorFromResponse(response);
  return (await response.json()) as TuneFormCar[];
}

export async function fetchAccCars(): Promise<{ id: number; name: string; class?: string }[]> {
  return (await platformClient.api.acc.cars.$get()).json() as Promise<{ id: number; name: string; class?: string }[]>;
}

export async function fetchAcEvoCars(): Promise<GameCarOption[]> {
  return (await platformClient.api["ac-evo"].cars.$get()).json() as Promise<GameCarOption[]>;
}

export async function fetchTuneUsage(id: number): Promise<TuneUsage> {
  return rpcJson<TuneUsage>(await client.api.tunes[":id"].usage.$get({ param: { id: String(id) } }));
}
