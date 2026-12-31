import { applyGameData } from "@raceiq/game-catalogs/games/game-data";
import { queryClient } from "@raceiq/client-platform/query/queryClient";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import type { GameData } from "@raceiq/game-catalogs/games/game-data";
import type { GameId } from "@raceiq/shared/games/ids";
import { client } from "./rpc";

const REQUEST_TIMEOUT_MS = 5_000;
const applied = new Set<GameId>();

/**
 * Waits until the pages of these games can show the server's car and track names. Without an answer
 * the bundled names stay, and the next navigation asks again.
 */
export async function loadGameData(gameIds: readonly GameId[]): Promise<void> {
  await Promise.all(gameIds.filter((gameId) => !applied.has(gameId)).map(async (gameId) => {
    try {
      const data = await queryClient.fetchQuery({
        queryKey: ["game-data", gameId],
        queryFn: async () => rpcJson<GameData>(await client.api["game-data"][":gameId"].$get(
          { param: { gameId } },
          { init: { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) } },
        )),
        staleTime: Number.POSITIVE_INFINITY,
        retry: false,
      });
      if (applied.has(gameId)) return;
      applyGameData(data);
      applied.add(gameId);
    } catch (error) {
      console.warn(`[GameData] ${gameId}: keeping the built-in car and track names`, error);
    }
  }));
}
