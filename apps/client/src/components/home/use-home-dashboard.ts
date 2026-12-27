import { tryGetGame } from "@raceiq/shared/games/registry";
import type { DashboardEntityTotal, DashboardRecentSession } from "@raceiq/shared/racing/sessions/dashboard";
import type { GameId } from "@raceiq/shared/games/ids";
import { getLMUCar } from "@raceiq/game-lmu-metadata/catalog";
import { useQueries } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useMemo, useState } from "react";
import { indexProcessingById, useSessions } from "@raceiq/client-platform/hooks/session-queries";
import { useDashboard, useDashboardRecap } from "@raceiq/client-platform/hooks/dashboard";
import { useDashboardCar } from "@raceiq/client-platform/hooks/dashboard-cars";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { useTrackOutline, useTrackSectorBoundaries } from "@raceiq/client-platform/hooks/track-queries";
import { client } from "@/lib/rpc";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import { resolveSectorStarts } from "@/components/sector-status";
import { resolveTrackDisplayName } from "@raceiq/client-platform/format/track-display-name";
import { m } from "@raceiq/client-platform/messages";
import { getGameRoute, useGameId } from "@raceiq/client-platform/stores/game";
import type { DashboardState, HomeDashboardProps, LatestActivity } from "./types";
import type { PeriodKey } from "@raceiq/client-platform/hooks/dashboard";

/** Everything both home pages show, for the active game or, without one, for all games. */
export function useHomeDashboard(): HomeDashboardProps {
  const gameId = useGameId();
  const navigate = useNavigate();
  const { displaySettings } = useSettings();
  const [period, setPeriod] = useState<PeriodKey>("week");
  const dashboard = useDashboard(period);
  // While many sessions are rebuilt the server answers with zeros that are not totals yet.
  const response = dashboard.data?.coverage.metadataComplete ? dashboard.data : null;
  const recentSessions = useMemo(() => response?.recentSessions ?? [], [response]);
  const latestSession = response?.latestSession ?? null;

  const sessionMetadata = useSessions({ allGames: gameId == null });
  const processing = useSessionProcessing(sessionMetadata.data, recentSessions, latestSession);
  const isReady = useCallback(
    (session: DashboardRecentSession) => !processing.isLoading && processing.byId.get(session.id)?.state === "ready",
    [processing],
  );

  const latest = useLatestActivity(latestSession, latestSession != null && isReady(latestSession));
  const names = useDashboardNames(response);

  return {
    response,
    state: loadState(dashboard.isError, response != null),
    period,
    onPeriodChange: setPeriod,
    imperial: displaySettings.unit === "imperial",
    latest: latest && {
      ...latest,
      ...latestNames(latest.session, names),
      processing: processing.byId.get(latest.session.id),
      processingLoading: processing.isLoading,
    },
    ...names,
    canOpenSession: isReady,
    onOpenSession: (session) => { void navigate({ to: sessionPath(session) as never }); },
    onRefreshProcessing: () => { void sessionMetadata.refetch(); },
  };
}

function loadState(isError: boolean, isLoaded: boolean): DashboardState {
  if (isError) return "error";
  return isLoaded ? "ready" : "loading";
}

function useSessionProcessing(metadata: ReturnType<typeof useSessions>["data"], recentSessions: DashboardRecentSession[], latestSession: DashboardRecentSession | null) {
  return useMemo(() => {
    // Free-roam runs of one visit share its session id.
    const ids = new Set([...recentSessions, ...(latestSession ? [latestSession] : [])].map((session) => session.id));
    return indexProcessingById(metadata, [...ids]);
  }, [metadata, recentSessions, latestSession]);
}

function sessionPath({ gameId, id, run }: DashboardRecentSession): string {
  const base = `${getGameRoute(gameId)}/sessions/${id}`;
  return run ? `${base}/replay/${run.lapId}` : `${base}/analyse/debrief`;
}

function latestNames({ gameId, car, track, run }: DashboardRecentSession, names: DashboardNames): Pick<LatestActivity, "trackName" | "carName"> {
  return {
    trackName: run?.routeName ?? track.name ?? names.trackName(gameId, track.id ?? ""),
    carName: car.name ?? names.carName(gameId, car.id ?? ""),
  };
}

type LoadedLatest = Omit<LatestActivity, "trackName" | "carName" | "processing" | "processingLoading">;

function useLatestActivity(session: DashboardRecentSession | null, ready: boolean): LoadedLatest | null {
  const gameId = session?.gameId ?? null;
  const carId = session?.car.id ?? undefined;
  const latestRecap = useLatestRecap(session, ready);
  const { data: outline } = useTrackOutline(session?.track.id ?? undefined, gameId, session?.run?.routeId);
  const { data: bounds } = useTrackSectorBoundaries(session?.run ? undefined : session?.track.id ?? undefined, gameId);
  const car = useDashboardCar(gameId, carId, carId != null);
  if (!session) return null;
  return {
    session,
    ...latestRecap,
    outline,
    sectorStarts: resolveSectorStarts(latestRecap.recap?.sectors?.length ?? 0, latestRecap.recap?.sectorStarts, bounds),
    carImageUrl: car?.imageUrl || car?.specs?.imageUrl || undefined,
    ...latestPaths(session, ready, latestRecap.recap),
  };
}

function useLatestRecap(session: DashboardRecentSession | null, ready: boolean): Pick<LatestActivity, "recap" | "recapState"> {
  const gameId = session?.gameId ?? null;
  // A free-roam run is no session: it has its own route and sectors, never a session recap.
  const recapId = ready && session && !session.run ? session.id : null;
  const recap = useDashboardRecap(recapId, gameId);
  return {
    recap: recap.data,
    recapState: loadState(recap.isError, session?.run != null || recap.data != null),
  };
}

function latestPaths({ gameId, id, run }: DashboardRecentSession, ready: boolean, recap: LatestActivity["recap"]): Pick<LatestActivity, "analysePath" | "replayPath"> {
  if (!ready) return { analysePath: null, replayPath: null };
  const base = `${getGameRoute(gameId)}/sessions/${id}`;
  const replayLap = run?.lapId ?? recap?.bestLapId ?? null;
  return {
    analysePath: run ? null : `${base}/analyse/debrief`,
    replayPath: replayLap === null ? null : `${base}/replay/${replayLap}`,
  };
}

type DashboardNames = Pick<HomeDashboardProps, "trackName" | "carName">;

function useDashboardNames(response: HomeDashboardProps["response"]): DashboardNames {
  const requests = useMemo(() => {
    const idsByGame = new Map<GameId, Set<string>>();
    for (const track of [...(response?.trackDistribution.topFive ?? []), ...(response?.favouriteTrack ? [response.favouriteTrack] : [])]) {
      const ids = idsByGame.get(track.gameId) ?? new Set<string>();
      ids.add(track.identity);
      idsByGame.set(track.gameId, ids);
    }
    return [...idsByGame].map(([gameId, ids]) => ({ gameId, tracks: JSON.stringify([...ids].sort()) }));
  }, [response]);
  const resolved = useQueries({
    queries: requests.map(({ gameId, tracks }) => ({
      queryKey: ["resolve-names", gameId, tracks, ""],
      queryFn: async () => rpcJson<{ trackNames: Record<string, string> }>(await client.api["resolve-names"].$get({ query: { gameId, tracks } })),
    })),
  });
  return useMemo(() => {
    const tracks: Record<string, string> = {};
    const cars: Record<string, string> = {};
    requests.forEach(({ gameId }, index) => {
      for (const [identity, name] of Object.entries(resolved[index]?.data?.trackNames ?? {})) if (name) tracks[`${gameId}:${identity}`] = name;
    });
    for (const session of response?.recentSessions ?? []) {
      if (session.car.id != null && session.car.name) cars[`${session.gameId}:${session.car.id}`] = session.car.name;
      if (session.track.id != null && session.track.name) tracks[`${session.gameId}:${session.track.id}`] = session.track.name;
    }
    return {
      trackName: (gameId: GameId, identity: string, route?: DashboardEntityTotal["route"]) =>
        route?.routeName ?? resolveTrackDisplayName(gameId, { trackIdentity: identity }, tracks) ?? m.home_insights_unknown_track(),
      carName: (gameId: GameId, identity: string) =>
        cars[`${gameId}:${identity}`]?.trim()
        || tryGetGame(gameId)?.getCarName(identity)
        || (gameId === "lmu" ? getLMUCar(identity)?.name : undefined)
        || m.home_insights_unknown_car(),
    };
  }, [requests, resolved, response]);
}
