import { useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query";
import {
  RACING_LINE_GAMES,
  type LapRacingLineComparison,
  type PersonalRacingLine,
} from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { GameId } from "@raceiq/shared/games/ids";
import { client } from "../rpc/platform-client";
import { rpcJson } from "../rpc/rpc-json";

function isRacingLineGame(gameId: GameId): boolean {
  return (RACING_LINE_GAMES as readonly string[]).includes(gameId);
}

function pollWhileComputing(data: PersonalRacingLine | LapRacingLineComparison | undefined): number | false {
  return data?.status === "computing" ? data.retryAfterMs : false;
}

export function usePersonalRacingLine(gameId: GameId, trackId: string | undefined, carId: string | undefined): UseQueryResult<PersonalRacingLine> {
  return useQuery({
    queryKey: ["racing-line", gameId, trackId, carId],
    queryFn: async () => rpcJson<PersonalRacingLine>(await client.api["racing-line"].$get({ query: { trackId: trackId!, carId: carId! } }, { headers: { "X-Game-Id": gameId } })),
    enabled: isRacingLineGame(gameId) && !!trackId && !!carId,
    refetchInterval: (query) => pollWhileComputing(query.state.data),
    refetchIntervalInBackground: false,
    staleTime: 0,
  });
}

function lapRacingLineOptions(gameId: GameId, lapId: number | undefined, personalLapSetHash: string | undefined) {
  return {
    queryKey: ["lap-racing-line", gameId, lapId, personalLapSetHash],
    queryFn: async () => rpcJson<LapRacingLineComparison>(await client.api.laps[":id"]["racing-line"].$get({ param: { id: String(lapId!) } }, { headers: { "X-Game-Id": gameId } })),
    enabled: isRacingLineGame(gameId) && lapId !== undefined,
    refetchInterval: (query: { state: { data: LapRacingLineComparison | undefined } }) => pollWhileComputing(query.state.data),
    refetchIntervalInBackground: false,
    staleTime: (query: { state: { data: LapRacingLineComparison | undefined } }) => (query.state.data?.status === "ready" && query.state.data.basisLapSetHash === personalLapSetHash ? Infinity : 0),
  };
}

export function useLapRacingLine(gameId: GameId, lapId: number | undefined, personalLapSetHash?: string): UseQueryResult<LapRacingLineComparison> {
  return useQuery(lapRacingLineOptions(gameId, lapId, personalLapSetHash));
}

/** Disabled until the personal line is ready: a comparison requested earlier only polls and is refetched under the new hash. */
export function lapRacingLinesOptions(gameId: GameId, lapIds: readonly number[], personalLapSetHash: string | undefined) {
  return lapIds.map((lapId) => {
    const options = lapRacingLineOptions(gameId, lapId, personalLapSetHash);
    return { ...options, enabled: options.enabled && personalLapSetHash !== undefined };
  });
}

export function useLapRacingLines(gameId: GameId, lapIds: readonly number[], personalLapSetHash?: string): UseQueryResult<LapRacingLineComparison>[] {
  return useQueries({ queries: lapRacingLinesOptions(gameId, lapIds, personalLapSetHash) });
}
