import { createRpcClient } from "@raceiq/client-platform/rpc/client";
import { client as platformClient } from "@raceiq/client-platform/rpc/platform-client";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import type { FuelCalculatorBaseline } from "@raceiq/shared/racing/fuel-calculator";
import type { OverlaysRoutes } from "../server";

export const client = createRpcClient<OverlaysRoutes>();

export async function fetchFuelBaseline(gameId: string): Promise<FuelCalculatorBaseline> {
  return rpcJson<FuelCalculatorBaseline>(await platformClient.api["fuel-calculator"].$get({}, { headers: { "X-Game-Id": gameId } }));
}
