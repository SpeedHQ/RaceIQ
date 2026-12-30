import { getGame } from "@raceiq/shared/games/registry";
import type { GameId } from "@raceiq/shared/games/ids";
import { useNavigate } from "@tanstack/react-router";

/** Opens the experiment pages of any game. */
export function useExperimentNavigation() {
  const navigate = useNavigate();
  const gameid = (gameId: GameId) => getGame(gameId).routePrefix;
  return {
    openList: (gameId: GameId) => void navigate({ to: "/$gameid/experiments", params: { gameid: gameid(gameId) } }),
    openExperiment: (gameId: GameId, id: number) => void navigate({ to: "/$gameid/experiments/$experimentId", params: { gameid: gameid(gameId), experimentId: String(id) } }),
    openReview: (gameId: GameId, id: number, search: { versionId?: number; laps?: string }) => void navigate({ to: "/$gameid/experiments/$experimentId/review", params: { gameid: gameid(gameId), experimentId: String(id) }, search }),
  };
}
