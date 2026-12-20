import { useQuery } from "@tanstack/react-query";
import type { GameId } from "@raceiq/shared/games/ids";
import { useRaceStrategyHost } from "./host";
import { RaceStrategySnapshotSchema } from "@raceiq/race-strategy-core/contracts/race-time-strategy";

export const liveStrategyKeys = {
  prefix: ["race-strategy-snapshot"] as const,
  snapshot: (gameId: GameId | null, sessionId: number | null) => ["race-strategy-snapshot", gameId, sessionId] as const,
};

export function useRaceStrategySnapshot(gameId: GameId | null, sessionId: number | null) {
  const { api } = useRaceStrategyHost();
  return useQuery({
    queryKey: liveStrategyKeys.snapshot(gameId, sessionId),
    enabled: gameId != null && sessionId != null,
    retry: false,
    queryFn: async () => RaceStrategySnapshotSchema.parse(await api.strategySnapshot(gameId!, sessionId!)),
  });
}
