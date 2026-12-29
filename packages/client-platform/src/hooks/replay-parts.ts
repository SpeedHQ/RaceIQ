import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { decodeReplayPart, type ReplayPartsLoading, type ReplayPartsResponse, type ReplaySummaryResponse } from "@raceiq/lap-replay-contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { queryKeys } from "../query/query-keys";
import { client } from "../rpc/platform-client";
import { errorFromResponse } from "../rpc/rpc-error";
import { useGameId } from "../stores/game";
import { canReadLapMetadata, invalidateProcessingMetadata, isProcessingReadinessError, semanticTelemetryBody, useLaps, useSessionLaps } from "./laps";
import { keepsShownParts, partIndexAt, ReplayPartsLoader, shownReplay, type ReplayPartFetchers, type ReplayPartsState } from "./replay-parts-loader";

function serverParts(lapId: number, gameId: GameId, revision: string): ReplayPartFetchers {
  const replay = client.api.laps[":id"];
  const id = String(lapId), headers = { "X-Game-Id": gameId };
  return {
    async part(index, signal) {
      const response = await replay["replay-parts"][":index"].$get({ param: { id, index: String(index) }, query: { revision } }, { headers, init: { signal } });
      if (!response.ok) throw await errorFromResponse(response);
      const buffer = await response.arrayBuffer();
      return { buffer, data: decodeReplayPart(buffer) };
    },
    async summary(signal) {
      const response = await replay["replay-summary"].$get({ param: { id }, query: { revision } }, { headers, init: { signal } });
      if (!response.ok) throw await errorFromResponse(response);
      return await response.json() as ReplaySummaryResponse;
    },
  };
}

/** The list of a lap's parts, read once the lap's recording is ready. */
function useReplayPartsList(lapId: number | null, gameId: GameId | null, sessionId?: number) {
  const queryClient = useQueryClient();
  const gameLaps = useLaps({ enabled: sessionId == null && lapId != null });
  const sessionLaps = useSessionLaps(sessionId ?? null);
  const lapsQuery = sessionId == null ? gameLaps : sessionLaps;
  const ready = lapId != null && gameId != null && canReadLapMetadata(lapsQuery.data, lapsQuery.isError, [lapId]);
  const { data: list, error, refetch } = useQuery({
    queryKey: queryKeys.lapReplayParts(lapId, gameId),
    queryFn: async ({ signal }) => {
      if (lapId == null) throw new Error("Missing lap ID");
      if (!gameId) throw new Error("Missing game context");
      const response = await client.api.laps[":id"]["replay-parts"].$get({ param: { id: String(lapId) } }, { headers: { "X-Game-Id": gameId }, init: { signal } });
      return await semanticTelemetryBody(response) as ReplayPartsResponse;
    },
    enabled: ready,
    // The parts are kept by the replay, so a list without them is of no use to the next visit.
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnMount: (current) => isProcessingReadinessError(current.state.error) ? "always" : false,
  });
  useEffect(() => {
    if (!isProcessingReadinessError(error) || lapId == null || gameId == null) return;
    void invalidateProcessingMetadata(queryClient).then(() => {
      const latestLaps = queryClient.getQueryData<LapMeta[]>(sessionId == null ? ["laps", gameId] : ["session-laps", gameId, sessionId]);
      if (latestLaps && canReadLapMetadata(latestLaps, false, [lapId])) void refetch();
    });
  }, [gameId, lapId, sessionId, error, refetch, queryClient]);

  return { list, error, refetch, lapsError: lapsQuery.error, blocked: lapId != null && !ready };
}

function firstPartToLoad(list: ReplayPartsResponse, cursorSeconds: number | null, initialFrame = 0): number {
  return cursorSeconds !== null
    ? partIndexAt(list, cursorSeconds)
    : Math.max(0, list.parts.findLastIndex((part) => part.firstFrame <= initialFrame));
}

/** Loads the listed parts and keeps what has arrived of them. */
function usePartsLoader(list: ReplayPartsResponse | undefined, refetch: ReturnType<typeof useReplayPartsList>["refetch"], lapId: number | null, gameId: GameId | null, initialFrame?: number) {
  const [held, setHeld] = useState<{ lapId: number; state: ReplayPartsState } | null>(null);
  const loader = useRef<{ lapId: number; parts: ReplayPartsLoader; list: ReplayPartsResponse } | null>(null);
  // Where playback stands; it decides which part loads next and survives a new list of parts.
  const cursor = useRef<{ lapId: number; seconds: number } | null>(null);
  const initialFrameRef = useRef(initialFrame);
  initialFrameRef.current = initialFrame;

  useEffect(() => {
    if (!list || lapId == null || gameId == null) return;
    const start = firstPartToLoad(list, cursor.current?.lapId === lapId ? cursor.current.seconds : null, initialFrameRef.current);
    const parts = new ReplayPartsLoader(list, start, serverParts(lapId, gameId, list.revision), (state) => {
      setHeld((previous) => previous?.lapId === lapId && keepsShownParts(previous.state, state) ? previous : { lapId, state });
    }, () => {
      void refetch().then((result) => {
        if (loader.current?.parts === parts && result.data === list) parts.fail(result.error ?? new Error("The recording changed while it was loading"));
      });
    });
    loader.current = { lapId, parts, list };
    parts.start();
    return () => {
      parts.stop();
      loader.current = null;
    };
  }, [list, lapId, gameId, refetch]);

  const onCursor = useCallback((seconds: number) => {
    const current = loader.current;
    if (!current) return;
    cursor.current = { lapId: current.lapId, seconds };
    current.parts.focus(partIndexAt(current.list, seconds));
  }, []);
  const retry = useCallback(() => {
    if (loader.current) loader.current.parts.retry();
    else void refetch();
  }, [refetch]);
  return { held, onCursor, retry };
}

/** One lap's replay, loaded in parts around the cursor. `initialFrame` counts over the whole lap. */
export function useLapReplayParts(lapId: number | null, sessionId?: number, initialFrame?: number) {
  const gameId = useGameId();
  const { list, error, refetch, lapsError, blocked } = useReplayPartsList(lapId, gameId ?? null, sessionId);
  const { held, onCursor, retry } = usePartsLoader(list, refetch, lapId, gameId ?? null, initialFrame);

  const state = !blocked && !isProcessingReadinessError(error) && held?.lapId === lapId ? held.state : null;
  const loading = useMemo((): ReplayPartsLoading => ({ failedParts: state?.failedParts ?? [], summaryFailed: state?.summaryFailed ?? false, onCursor, retry }), [state?.failedParts, state?.summaryFailed, onCursor, retry]);
  const shown = shownReplay(state, error);
  const failure = lapsError ?? shown.error;
  return {
    source: shown.source,
    loading,
    error: failure,
    /** What keeps the whole lap from being shown; playback of the parts that did load only needs `error`. */
    wholeLapError: failure ?? state?.error ?? null,
    isLoading: blocked ? !lapsError : lapId != null && !shown.source && !failure && list?.frameCount !== 0,
  };
}

export type LapReplayParts = ReturnType<typeof useLapReplayParts>;
