import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import type { GameId } from "@raceiq/shared/games/ids";
import { queryOptions } from "@tanstack/react-query";

export type InstallStatus = { directory: string | null; source: "automatic" | "manual" | null; detected: boolean };

export const gameInstallEndpoint = (gameId: GameId) => `/api/replay/game-installs/${gameId}`;

/** Where the game is installed; `null` on a dashboard that is not on the RaceIQ computer. */
export const gameInstallQuery = (gameId: GameId) => queryOptions({
  queryKey: ["game-install", gameId],
  queryFn: async (): Promise<InstallStatus | null> => {
    const response = await authenticatedFetch(gameInstallEndpoint(gameId));
    if (response.status === 403) return null;
    if (!response.ok) throw new Error("game-install-status");
    return response.json();
  },
  retry: false,
});
