import type { RaceResult } from "@raceiq/shared/racing/results/types";
import { useQuery, queryOptions, useQueries } from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { IRacingIncidentReport } from "@raceiq/shared/racing/sessions/iracing-incidents";
import type { ProcessingMetadata, SessionMeta, SessionRecap, SessionRecapEvidence } from "@raceiq/shared/racing/sessions/types";
import { client } from "../rpc/platform-client";
import { rpcJson } from "../rpc/rpc-json";
import { useGameId } from "../stores/game";
import { queryKeys } from "../query/query-keys";

const subscribeToVisibility = (onChange: () => void) => {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
};

const getDocumentVisible = () => typeof document === "undefined" || document.visibilityState === "visible";

/** Metadata lists refresh on their own only while visible and some row is still being prepared. */
export function pendingMetadataRefetchInterval(items: readonly { processing: ProcessingMetadata }[] | undefined, visible: boolean): number | false {
  return visible && items?.some(({ processing }) => processing.state === "queued" || processing.state === "processing") ? 2_000 : false;
}

export function usePendingMetadataRefetchInterval<T extends { processing: ProcessingMetadata }>() {
  const visible = useSyncExternalStore(subscribeToVisibility, getDocumentVisible, () => true);
  return useCallback((query: { state: { data?: readonly T[] } }) => pendingMetadataRefetchInterval(query.state.data, visible), [visible]);
}

export function indexProcessingById<T extends { id: number; processing: ProcessingMetadata }>(
  items: readonly T[] | undefined,
  ids: readonly number[],
): { isLoading: boolean; byId: ReadonlyMap<number, ProcessingMetadata> } {
  const requested = new Set(ids);
  const byId = new Map<number, ProcessingMetadata>();
  for (const item of items ?? []) {
    if (requested.has(item.id)) byId.set(item.id, item.processing);
  }
  return { isLoading: items === undefined, byId };
}


export function useSessions(options?: { allGames?: boolean; gameId?: GameId | null; pollMs?: number }) {
  const routeGameId = useGameId();
  const { allGames = false, gameId = routeGameId, pollMs } = options ?? {};
  const queryGameId = allGames ? null : gameId;
  const pendingInterval = usePendingMetadataRefetchInterval<SessionMeta>();
  return useQuery({
    queryKey: ["sessions", queryGameId],
    queryFn: async () => rpcJson<SessionMeta[]>(await client.api.sessions.$get({ query: { gameId: queryGameId ?? undefined } })),
    refetchInterval: pollMs ?? pendingInterval,
    refetchIntervalInBackground: pollMs !== undefined,
  });
}

export function useSessionRecap(sessionId: number | null | undefined, gameId: GameId | null | undefined) {
  return useQuery({
    queryKey: ["session-recap", sessionId ?? null, gameId ?? null],
    queryFn: async () => {
      if (sessionId == null || !gameId) throw new Error("useSessionRecap: sessionId and gameId are required");
      const res = await client.api.sessions[":id"].recap.$get({ param: { id: String(sessionId) }, query: { gameId } });
      return rpcJson<SessionRecap>(res);
    },
    enabled: sessionId != null && !!gameId,
  });
}

/** The recap as soon as it is known; weather and native sector starts not stored yet are filled in once the capture is parsed. */
export function useSessionRecapWithEvidence(sessionId: number | null | undefined, gameId: GameId | null | undefined) {
  const { data: recap, isLoading, isError, refetch } = useSessionRecap(sessionId, gameId);
  const { data: evidence } = useQuery({
    queryKey: ["session-recap", sessionId ?? null, gameId ?? null, "evidence"],
    queryFn: async () => {
      if (sessionId == null || !gameId) throw new Error("useSessionRecapWithEvidence: sessionId and gameId are required");
      return rpcJson<SessionRecapEvidence>(await client.api.sessions[":id"].recap.evidence.$get({ param: { id: String(sessionId) }, query: { gameId } }));
    },
    enabled: recap?.evidencePending === true,
  });
  const data = useMemo(() => recap && evidence ? { ...recap, ...evidence } : recap, [recap, evidence]);
  return { data, isLoading, isError, refetch };
}

const sessionResultQuery = (sessionId: number | null | undefined, gameId: GameId | null | undefined, enabled = true) => queryOptions({
  queryKey: queryKeys.sessionResult(sessionId ?? null, gameId ?? null),
  queryFn: async () => {
    if (sessionId == null || !gameId) throw new Error("useSessionResult: sessionId and gameId are required");
    const response = await client.api.sessions[":id"].result.$get({
      param: { id: String(sessionId) },
      query: { gameId },
    });
    return rpcJson<RaceResult>(response);
  },
  enabled: enabled && sessionId != null && !!gameId,
});

export function useSessionResult(sessionId: number | null | undefined, gameId: GameId | null | undefined, enabled = true) {
  return useQuery(sessionResultQuery(sessionId, gameId, enabled));
}

const resultData = (results: readonly { data: RaceResult | undefined }[]) => results.map(({ data }) => data);

/** In the order of `sessionIds`; undefined until a result has loaded. */
export function useSessionResults(sessionIds: readonly number[], gameId: GameId | null | undefined): readonly (RaceResult | undefined)[] {
  return useQueries({ queries: sessionIds.map((sessionId) => sessionResultQuery(sessionId, gameId)), combine: resultData });
}

export function useIRacingIncidentReport(sessionId: number | null | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.iracingIncidentReport(sessionId ?? null),
    queryFn: async () => {
      if (sessionId == null) throw new Error("useIRacingIncidentReport: sessionId is required");
      return rpcJson<IRacingIncidentReport>(await client.api.iracing.sessions[":id"].incidents.$get({ param: { id: String(sessionId) } }));
    },
    enabled: enabled && sessionId != null,
  });
}
