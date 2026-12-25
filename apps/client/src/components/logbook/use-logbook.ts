import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useCarsCatalogueHost } from "@raceiq/cars-catalogue/ui";
import type { Point, TrackInfo, TrackSegment } from "@raceiq/shared/racing/tracks/track-info";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LogbookResponse, LogbookVisit } from "@raceiq/shared/racing/laps/logbook";
import { useResolveNames, useTracks } from "@raceiq/client-platform/hooks/catalog-queries";
import { client } from "@/lib/rpc";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import { getLocale } from "@raceiq/client-platform/runtime";
import { loadLogbookCars, type LogbookCar } from "./cars";
import { drivenIds, newestFirst } from "./derive";
import { withDisplayName } from "./format";
import { outlineGeometry, trackCorners, type OutlineGeometry } from "./track-geometry";

const NO_VISITS: LogbookVisit[] = [];
const NO_TRACKS: TrackInfo[] = [];
const NO_CARS: LogbookCar[] = [];

export type NamedTrack = Pick<TrackInfo, "id" | "name"> & { info?: TrackInfo };

function useVisits(gameId: GameId) {
  return useQuery({
    queryKey: ["logbook", gameId],
    queryFn: async () => rpcJson<LogbookResponse>(await client.api.logbook.$get({}, { headers: { "X-Game-Id": gameId } })),
    select: (response) => newestFirst(response.visits),
  });
}

function useLogbookCars(gameId: GameId) {
  const host = useCarsCatalogueHost();
  return useQuery({
    queryKey: ["logbook-cars", gameId, getLocale()],
    queryFn: () => loadLogbookCars(host, gameId),
    staleTime: gameId === "ams2" ? 15_000 : Infinity,
    refetchInterval: gameId === "ams2" ? 30_000 : false,
  });
}

function unlistedCar(id: string, name: string): LogbookCar {
  return { id, name, title: name, shelfName: name, group: "" };
}

/** Visits joined to the game's catalogs. Driven items the catalog lacks keep the server's resolved name. */
export function useLogbook(gameId: GameId) {
  const visitsQuery = useVisits(gameId);
  const tracksQuery = useTracks();
  const carsQuery = useLogbookCars(gameId);
  const visits = visitsQuery.data ?? NO_VISITS;
  const tracks = useMemo(() => tracksQuery.data?.map(withDisplayName) ?? NO_TRACKS, [tracksQuery.data]);
  const cars = carsQuery.data ?? NO_CARS;

  const catalogTracks = useMemo(() => new Map(tracks.map((track) => [track.id, track])), [tracks]);
  const catalogCars = useMemo(() => new Map(cars.map((car) => [car.id, car])), [cars]);
  const isPending = visitsQuery.isPending || tracksQuery.isPending || carsQuery.isPending;
  const missingTrackIds = isPending ? [] : drivenIds(visits, "trackId").filter((id) => !catalogTracks.has(id));
  const missingCarIds = isPending ? [] : drivenIds(visits, "carId").filter((id) => !catalogCars.has(id));
  const { data: names } = useResolveNames(missingTrackIds, missingCarIds);

  const trackOf = (id: string): NamedTrack => {
    const info = catalogTracks.get(id);
    return { id, name: info?.name ?? names?.trackNames[id] ?? id, info };
  };
  const carOf = (id: string): LogbookCar => {
    const listed = catalogCars.get(id);
    if (listed) return listed;
    const name = names?.carNames[id] ?? id;
    // AC Evo records a display name whose punctuation can differ from the catalog id's; its resolved name matches.
    const sameName = cars.find((car) => car.name === name);
    return sameName ? { ...sameName, id } : unlistedCar(id, name);
  };

  return {
    visits,
    tracks,
    cars,
    trackOf,
    carOf,
    isPending,
    isError: visitsQuery.isLoadingError || tracksQuery.isLoadingError || carsQuery.isLoadingError,
    retry: () => {
      for (const query of [visitsQuery, tracksQuery, carsQuery]) if (query.isError) void query.refetch();
    },
  };
}

/** `null` data means the track has no outline. */
export function useOutline(gameId: GameId, trackId: string, enabled: boolean) {
  return useQuery<OutlineGeometry | null>({
    queryKey: ["logbook-outline", gameId, trackId],
    queryFn: async () => {
      const response = await client.api["track-outline"][":trackId"].$get({
        param: { trackId: encodeURIComponent(trackId) },
        query: { gameId, optional: "1" },
      });
      const data = await rpcJson<Point[] | { points?: Point[] }>(response);
      return outlineGeometry(Array.isArray(data) ? data : (data.points ?? []));
    },
    enabled,
    staleTime: Infinity,
  });
}

export function useCorners(gameId: GameId, trackId: string, geometry: OutlineGeometry | null | undefined) {
  const { data } = useQuery({
    queryKey: ["logbook-corners", gameId, trackId],
    queryFn: async () => {
      const response = await client.api["track-sectors"][":trackId"].$get({
        param: { trackId: encodeURIComponent(trackId) },
        query: { gameId },
      });
      return rpcJson<{ segments: TrackSegment[] }>(response);
    },
    enabled: !!geometry,
    staleTime: Infinity,
  });
  return useMemo(() => (geometry && data ? trackCorners(geometry, data.segments) : []), [geometry, data]);
}
