import type { TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect } from "react";
import { isReplaySceneryEnabled } from "@raceiq/frontend-pure/replay-scenery";
import { resolveLMUTrack } from "@raceiq/game-lmu-metadata/catalog";
import type { GameId } from "@raceiq/shared/games/ids";
import type { PitLine } from "@raceiq/shared/racing/tracks/track-info";
import { client } from "../rpc/platform-client";
import { rpcJson } from "../rpc/rpc-json";
import { useGameId } from "../stores/game";
import { queryKeys } from "../query/query-keys";
// Route identity types remain explicit until generated client routes catch up.
type TrackIdGet = (input: { param: { trackId: string }; query: { gameId?: string } }) => Promise<Response>;
type TrackIdRoutes = {
  "track-name": { ":trackId": { $get: TrackIdGet } };
  "track-sectors": { ":trackId": { $get: (input: { param: { trackId: string }; query: { gameId?: string; routeId?: string } }) => Promise<Response> } };
  "track-sector-boundaries": { ":trackId": { $get: TrackIdGet } };
  "track-outline": { ":trackId": { $get: (input: { param: { trackId: string }; query: { gameId?: string; optional?: "1"; routeId?: string } }) => Promise<Response> } };
  "track-boundaries": { ":trackId": { $get: (input: { param: { trackId: string }; query: { gameId?: string; routeId?: string } }) => Promise<Response> } };
  tracks: { ":trackId": { corners: { $get: TrackIdGet } } };
};
const trackIdRoutes = client.api as unknown as TrackIdRoutes;

function isUnresolvedLmuDisplayName(trackId: string | undefined, gameId: GameId | null) {
  return gameId === "lmu" && trackId != null && /\s/.test(trackId.trim()) && resolveLMUTrack(trackId) == null;
}

export function useTrackName(trackId: string | undefined) {
  const gameId = useGameId();
  return useQuery({
    queryKey: [...queryKeys.trackName(trackId!), gameId ?? null],
    queryFn: async () => {
      const res = await trackIdRoutes["track-name"][":trackId"].$get({ param: { trackId: encodeURIComponent(trackId!) }, query: { gameId: gameId! } });
      return res.ok ? res.text() : "";
    },
    enabled: trackId != null && trackId.length > 0 && gameId != null,
  });
}

/** `routeId` selects one route of an AC EVO free-roam map: its generated corners and straights. */
export function useTrackSectors(trackId: string | undefined, routeId?: string) {
  const gameId = useGameId();
  return useQuery({
    queryKey: [...queryKeys.trackSectors(trackId!), gameId ?? null, ...(routeId ? [routeId] : [])],
    queryFn: async () => {
      const res = await trackIdRoutes["track-sectors"][":trackId"].$get({ param: { trackId: encodeURIComponent(trackId!) }, query: { gameId: gameId!, routeId } });
      return rpcJson(res);
    },
    enabled: trackId != null && !!gameId && !isUnresolvedLmuDisplayName(trackId, gameId),
  });
}

export function useTrackSectorBoundaries(trackId: string | undefined, gameIdOverride?: GameId | null) {
  const storeGameId = useGameId();
  const gameId = gameIdOverride ?? storeGameId;
  return useQuery({
    queryKey: [...queryKeys.trackSectorBoundaries(trackId!), gameId ?? null],
    queryFn: async () => {
      const res = await trackIdRoutes["track-sector-boundaries"][":trackId"].$get({ param: { trackId: encodeURIComponent(trackId!) }, query: { gameId: gameId! } });
      return rpcJson<{ s1End: number; s2End: number } | null>(res);
    },
    enabled: trackId != null && !!gameId && !isUnresolvedLmuDisplayName(trackId, gameId),
  });
}

/** `routeId` selects one route of an AC EVO free-roam map, drawn instead of the whole map. */
export function useTrackOutline(trackId: string | undefined, gameIdOverride?: GameId | null, routeId?: string) {
  const storeGameId = useGameId();
  const gameId = gameIdOverride ?? storeGameId;
  const resolvedTrackId = gameId === "lmu" && typeof trackId === "string" && trackId ? resolveLMUTrack(trackId)?.id : trackId;
  return useQuery({
    queryKey: [...queryKeys.trackOutline(trackId!), gameId ?? null, ...(routeId ? [routeId] : [])],
    queryFn: async () => {
      if (!resolvedTrackId || !gameId) return null;
      const res = await trackIdRoutes["track-outline"][":trackId"].$get({ param: { trackId: encodeURIComponent(resolvedTrackId) }, query: { gameId, routeId, optional: "1" } });
      const outline = await rpcJson<{ points?: { x: number; z: number }[]; projection?: TrackProjection | null; ribbonEdges?: { leftEdge: { x: number; z: number }[]; rightEdge: { x: number; z: number }[] } | null; labels?: { text: string; x: number; z: number }[]; recorded?: boolean; source?: string; pitLines?: PitLine[]; closed?: boolean } | { x: number; z: number }[]>(
        res,
      );
      return !Array.isArray(outline) && outline.source === "unavailable" ? null : outline;
    },
    enabled: !!resolvedTrackId && !!gameId,
  });
}

/** `routeId` selects one route of an AC EVO free-roam map, which has no boundary of its own. */
function trackBoundariesOptions(trackId: string | undefined, gameId: GameId | null, routeId?: string) {
  return {
    queryKey: ["track-boundaries", trackId, gameId, ...(routeId ? [routeId] : [])],
    queryFn: async () => {
      const res = await trackIdRoutes["track-boundaries"][":trackId"].$get({ param: { trackId: encodeURIComponent(trackId!) }, query: { gameId: gameId ?? undefined, routeId } });
      return rpcJson(res);
    },
    enabled: trackId != null && !!gameId && !isUnresolvedLmuDisplayName(trackId, gameId),
  };
}

export function useTrackBoundaries(trackId: string | undefined, gameIdOverride?: GameId | null, routeId?: string) {
  const storeGameId = useGameId();
  return useQuery(trackBoundariesOptions(trackId, gameIdOverride ?? storeGameId, routeId));
}

export function usePrefetchReplayTrackBoundaries(gameId: GameId | null, trackId: string | null | undefined) {
  const queryClient = useQueryClient();
  useLayoutEffect(() => {
    if (!gameId || !trackId || gameId === "ac-evo" || gameId === "f1-2025" || !isReplaySceneryEnabled()) return;
    const options = trackBoundariesOptions(trackId, gameId);
    if (options.enabled) void queryClient.prefetchQuery(options);
  }, [queryClient, gameId, trackId]);
}

export interface TrackCorner {
  index: number;
  label: string;
  distanceStart: number;
  distanceEnd: number;
  minSpeedKph?: number;
  apexDistance?: number;
}

export function useTrackCorners(trackId: string | undefined, gameIdOverride?: GameId | null) {
  const storeGameId = useGameId();
  const gameId = gameIdOverride ?? storeGameId;
  return useQuery({
    queryKey: ["track-corners", trackId ?? null, gameId ?? null],
    queryFn: async () => {
      const res = await trackIdRoutes.tracks[":trackId"].corners.$get({
        param: { trackId: encodeURIComponent(trackId!) },
        query: { gameId: gameId! },
      });
      return rpcJson<TrackCorner[]>(res);
    },
    enabled: !!trackId && !!gameId && !isUnresolvedLmuDisplayName(trackId, gameId),
    staleTime: Number.POSITIVE_INFINITY,
  });
}
