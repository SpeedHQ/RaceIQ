import { routePrefixForGameId, supportsGameFeature } from "@raceiq/client-platform/routes/game-routes";
import { useGameStore } from "@raceiq/client-platform/stores/game";

export function useSupportsStrategy(): boolean {
  const gameId = useGameStore((state) => state.gameId);
  const prefix = gameId ? routePrefixForGameId(gameId) : undefined;
  return prefix != null && supportsGameFeature(prefix, "strategy");
}
