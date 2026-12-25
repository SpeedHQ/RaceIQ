import { createRpcClient } from "@raceiq/client-platform/rpc/client";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import type { LineSpreadTrace } from "@raceiq/analysis-core/racing/laps/consistency-types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { SessionAnalyseRoutes } from "../server";

const client = createRpcClient<SessionAnalyseRoutes>();

export async function fetchReviewLaps(gameId: GameId, trackId: string, carId: string, limit: number): Promise<LapMeta[]> {
  return rpcJson<LapMeta[]>(await client.api.laps.review.$get({ query: { gameId, trackId, carId, limit: String(limit) } }));
}

export async function fetchSessionLineSpread(gameId: GameId, sessionId: number, lapIds: readonly number[]): Promise<LineSpreadTrace> {
  return rpcJson<LineSpreadTrace>(await client.api.laps["review-line-spread"].$get({ query: { gameId, sessionId: String(sessionId), lapIds: lapIds.join(",") } }));
}
