import { createRpcClient } from "@raceiq/client-platform/rpc/client";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LocaleCode } from "@raceiq/shared/platform/i18n/locales";
import type { ResolvedTrackGuide } from "@raceiq/shared/racing/tracks/guide/types";
import type { TrackBoundaries, TrackSegment } from "@raceiq/shared/racing/tracks/track-info";
import type { Hono } from "hono";
import type { LeaderboardLap, LeaderboardTrack } from "@raceiq/online/contracts/leaderboard";
import type { LeaderboardRoutes } from "@raceiq/online/server/leaderboards";
import type { BlankEnv } from "hono/types";
import type { TrackLap } from "../contracts/laps";
import type { FreeRoamRouteKind, TimeAttackRouteResponse, TimeAttackRoutesResponse } from "../contracts/time-attack";
import type { RoadChartIndex, SectorBounds, SourcedTrackSectors, TrackOutline } from "../contracts/tracks";
import type { TracksCatalogueRoutes } from "../server";

/** The replay server mounts these under a wildcard source segment, so no exported server type has a path for them. */
type SceneRoutes = Hono<BlankEnv, {
  "/api/replay/evo-scene/road-chart": { $get: { input: { query: { map: string } }; output: RoadChartIndex; outputFormat: "json"; status: 200 | 404 | 503 } };
  "/api/replay/game-installs/:game": { $get: { input: { param: { game: GameId } }; output: { detected: boolean }; outputFormat: "json"; status: 200 | 404 } };
}, "/">;

const client = createRpcClient<TracksCatalogueRoutes>();
const sceneClient = createRpcClient<SceneRoutes>();
const leaderboardClient = createRpcClient<LeaderboardRoutes>();

const trackRequest = (id: string, gameId?: GameId) => ({ param: { trackId: encodeURIComponent(id) }, query: { gameId } });

export async function fetchTrackOutline(id: string, gameId?: GameId): Promise<TrackOutline> {
  const response = await client.api["track-outline"][":trackId"].$get(trackRequest(id, gameId));
  return await response.json() as unknown as TrackOutline;
}

export async function fetchTrackSectors(id: string, gameId?: GameId): Promise<SourcedTrackSectors | null> {
  const response = await client.api["track-sectors"][":trackId"].$get(trackRequest(id, gameId));
  return await response.json() as unknown as SourcedTrackSectors | null;
}

export async function fetchSectorBounds(id: string, gameId?: GameId): Promise<SectorBounds | null> {
  const response = await client.api["track-sector-boundaries"][":trackId"].$get(trackRequest(id, gameId));
  return await response.json() as unknown as SectorBounds | null;
}

export async function fetchTrackLaps(id: string, gameId?: GameId): Promise<TrackLap[] | null> {
  const response = await client.api.tracks[":trackId"]["all-laps"].$get(trackRequest(id, gameId));
  return await response.json() as unknown as TrackLap[] | null;
}

export async function fetchTrackGuide(id: string, gameId: GameId | undefined, locale: LocaleCode): Promise<ResolvedTrackGuide | null> {
  const response = await client.api["track-guide"][":trackId"].$get({ ...trackRequest(id, gameId), query: { gameId, locale } });
  return await response.json() as unknown as ResolvedTrackGuide | null;
}

export function putTrackSegments(id: string, gameId: GameId | undefined, segments: TrackSegment[]): Promise<{ ok: boolean }> {
  // The route validates its body itself, so its type has no body.
  const request = { ...trackRequest(id, gameId), json: { segments } };
  return client.api.tracks[":trackId"].segments.$put(request);
}

export function putSectorBounds(id: string, gameId: GameId | undefined, bounds: SectorBounds): Promise<{ ok: boolean }> {
  const request = { ...trackRequest(id, gameId), json: { s1End: bounds.s1End, s2End: bounds.s2End } };
  return client.api["track-sector-boundaries"][":trackId"].$put(request);
}

export async function fetchTrackBoundaries(id: string, gameId?: GameId): Promise<TrackBoundaries | null> {
  const response = await client.api["track-boundaries"][":trackId"].$get(trackRequest(id, gameId));
  return response.ok ? await response.json() as unknown as TrackBoundaries : null;
}

export async function fetchFreeRoamRoutes(map: string, kind: FreeRoamRouteKind): Promise<TimeAttackRoutesResponse> {
  const response = await client.api["ac-evo"]["free-roam"][":map"].routes[":kind"].$get({ param: { map, kind } });
  return await response.json() as TimeAttackRoutesResponse;
}

/** `null` when the map or route is unknown (404). */
export async function fetchFreeRoamRoute(map: string, kind: FreeRoamRouteKind, routeId: string): Promise<TimeAttackRouteResponse | null> {
  const response = await client.api["ac-evo"]["free-roam"][":map"].routes[":kind"][":routeId"].$get({ param: { map, kind, routeId } });
  return response.ok ? await response.json() as TimeAttackRouteResponse : null;
}

/** Rejects when the chart is unavailable, e.g. the game is not installed. */
export async function fetchRoadChartIndex(map: string): Promise<RoadChartIndex> {
  const response = await sceneClient.api.replay["evo-scene"]["road-chart"].$get({ query: { map } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** Whether the AC EVO installation that serves satellite and road chart layers is available. */
export async function fetchEvoSceneAvailable(): Promise<boolean> {
  const response = await sceneClient.api.replay["game-installs"][":game"].$get({ param: { game: "ac-evo" } });
  return response.ok && (await response.json()).detected;
}

export async function fetchLeaderboardTracks(gameId: GameId): Promise<LeaderboardTrack[]> {
  const response = await leaderboardClient.api.online.leaderboard.tracks.$get({ query: { gameId } });
  if (!response.ok) throw new Error(`Leaderboard tracks failed: ${response.status}`);
  return (await response.json()).tracks;
}

export async function fetchLeaderboardLaps(gameId: GameId, trackId: string): Promise<LeaderboardLap[]> {
  const response = await leaderboardClient.api.online.leaderboard.laps.$get({ query: { gameId, trackId } });
  if (!response.ok) throw new Error(`Leaderboard laps failed: ${response.status}`);
  return (await response.json()).laps;
}
